#!/usr/bin/env python3
"""Health-gated Caddy route activation; no app or Meet container changes."""
import argparse
import fcntl
import hashlib
import json
import os
import re
import subprocess
import urllib.request
from pathlib import Path
from render_caddy import render

ORIGIN = "https://webrtc.ananta.de"
MAX_JSON = 256 * 1024
CADDY = "ananta-public-caddy-1"

def sha(raw):
    return hashlib.sha256(raw).hexdigest()

def validate_api(raw):
    if len(raw) > MAX_JSON:
        raise ValueError("API health response too large")
    doc = json.loads(raw)
    if not isinstance(doc, dict) or doc.get("service") != "codecompass-api" or doc.get("status") not in {"ok", "ready"}:
        raise ValueError("unexpected CodeCompass API identity/readiness")

def validate_ui(raw):
    if not re.search(rb"<title(?:\s[^>]*)?>[^<]*CodeCompass[^<]*</title\s*>", raw, re.I):
        raise ValueError("not CodeCompass HTML")

def public_get(path, maximum, expected_type):
    with urllib.request.urlopen(ORIGIN + path, timeout=15) as result:
        if result.status != 200 or result.geturl() != ORIGIN + path:
            raise RuntimeError("unexpected HTTP status or redirect")
        if result.headers.get_content_type() != expected_type:
            raise RuntimeError("unexpected response content-type")
        return result.read(maximum)

def meet_baseline():
    root = public_get("/", 32 * 1024, "text/html")
    if b"WebRTC" not in root or b"CodeCompass" in root:
        raise RuntimeError("Meet root identity changed")
    for path in ("/healthz", "/readyz"):
        d = json.loads(public_get(path, MAX_JSON, "application/json"))
        if d.get("status") != "ok":
            raise RuntimeError("Meet not ready")
    cfg = public_get("/config", MAX_JSON, "application/json")
    return sha(root), sha(cfg)

def check_public():
    validate_api(public_get("/codecompass/api/health", MAX_JSON + 1, "application/json"))
    validate_ui(public_get("/codecompass/", 8192, "text/html"))

def docker(*args, input=None, timeout=30):
    outcome = subprocess.run(["docker", *args], input=input, capture_output=True, timeout=timeout)
    if outcome.returncode:
        # Docker/Caddy errors can include config values; report stage only.
        raise RuntimeError("Docker/Caddy command failed")
    return outcome.stdout

def upstream_ready():
    validate_api(docker("exec", CADDY, "wget", "-qO-", "http://codecompass-api:8080/codecompass/api/health"))
    # Bound the retrieved prefix. A failed transfer cannot satisfy validate_ui.
    validate_ui(docker("exec", CADDY, "sh", "-c",
        "wget -qO- http://codecompass-web:8080/codecompass/ | head -c 8192"))

def validate_candidate(data):
    docker("exec", "-i", CADDY, "caddy", "adapt", "--config", "/dev/stdin",
           "--adapter", "caddyfile", "--validate", input=data)

def reload():
    docker("exec", CADDY, "caddy", "reload", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile")

def write_in_place(path, data):
    # The existing single-file bind mount points at this inode. Preserve it.
    with path.open("r+b") as f:
        f.seek(0)
        f.write(data)
        f.truncate()
        f.flush()
        os.fsync(f.fileno())

def live_container_config():
    return docker("exec", CADDY, "cat", "/etc/caddy/Caddyfile")

def apply(path, backup_dir, expected):
    if os.geteuid() != 0:
        raise RuntimeError("run on existing host as authorized root operator")
    if path.is_symlink() or backup_dir.is_symlink():
        raise RuntimeError("unexpected symlink")
    backup_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    if backup_dir.stat().st_mode & 0o077:
        raise RuntimeError("backup directory must be operator-only")
    fd = os.open(backup_dir / "operation.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "wb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        original = path.read_bytes()
        if sha(original) != expected or live_container_config() != original:
            raise RuntimeError("active configuration drift or bind mount mismatch")
        candidate = render(original.decode("utf-8")).encode("utf-8")
        baseline = meet_baseline()
        upstream_ready()
        validate_candidate(candidate)
        if candidate == original:
            check_public()
            print("already_active_and_healthy")
            return
        backup = backup_dir / ("caddy-before-" + sha(original) + ".conf")
        if backup.exists():
            if backup.is_symlink() or backup.stat().st_mode & 0o077 or backup.read_bytes() != original:
                raise RuntimeError("existing backup invalid")
        else:
            bfd = os.open(backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
            with os.fdopen(bfd, "wb") as f:
                f.write(original)
                f.flush()
                os.fsync(f.fileno())
        if path.read_bytes() != original or live_container_config() != original:
            raise RuntimeError("concurrent change; no reload performed")
        changed = False
        written = False
        inode = path.stat().st_ino
        try:
            changed = True
            write_in_place(path, candidate)
            written = True
            if live_container_config() != candidate:
                raise RuntimeError("container did not see candidate")
            reload()
            check_public()
            if meet_baseline() != baseline:
                raise RuntimeError("Meet baseline changed")
            print("codecompass_routes_active; meet_baseline_unchanged")
        except Exception:
            if changed:
                # Restore only our own exact candidate, or the unchanged original.
                live = path.read_bytes()
                if path.stat().st_ino != inode or (written and live not in (original, candidate)):
                    raise RuntimeError("configuration changed unexpectedly; operator must reconcile")
                write_in_place(path, original)
                if live_container_config() != original:
                    raise RuntimeError("rollback mount mismatch")
                reload()
                if meet_baseline() != baseline:
                    raise RuntimeError("rollback Meet verification failed")
                print("candidate_failed; original_route_restored_and_meet_verified")
            raise

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--config", type=Path, required=True)
    p.add_argument("--backup-dir", type=Path)
    p.add_argument("--expected-sha256")
    p.add_argument("--apply", action="store_true")
    args = p.parse_args()
    if args.apply:
        if not args.backup_dir or not args.expected_sha256:
            p.error("--apply requires explicit backup directory and exact baseline digest")
        apply(args.config, args.backup_dir, args.expected_sha256)
    else:
        original = args.config.read_bytes()
        if live_container_config() != original:
            raise RuntimeError("bind mount mismatch")
        validate_candidate(render(original.decode("utf-8")).encode("utf-8"))
        meet_baseline()
        print("candidate_valid; meet_healthy; no_public_change", sha(original))

if __name__ == "__main__":
    main()
