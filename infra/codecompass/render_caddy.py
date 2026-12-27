#!/usr/bin/env python3
"""Render a CodeCompass route addition without modifying the input Caddyfile."""
import argparse
import re
from pathlib import Path

START = "\t# BEGIN CODECOMPASS ROUTES (managed)\n"
END = "\t# END CODECOMPASS ROUTES (managed)\n"
BLOCK = START + """\t@codecompass_api {
\t\tpath /codecompass/api /codecompass/api/*
\t}
\t@codecompass_ui {
\t\tpath /codecompass /codecompass/*
\t}
\t# API must precede the broader SPA matcher. Preserve the request path.
\thandle @codecompass_api {
\t\theader Permissions-Policy "camera=(), microphone=(), display-capture=(), geolocation=()"
\t\treverse_proxy codecompass-api:8080 {
\t\t\theader_up -X-Original-URL
\t\t\theader_up -X-Rewrite-URL
\t\t\theader_up -X-Forwarded-User
\t\t\theader_up -X-Forwarded-Roles
\t\t}
\t}
\thandle @codecompass_ui {
\t\t@codecompass_bare path /codecompass
\t\tredir @codecompass_bare /codecompass/ 308
\t\theader Permissions-Policy "camera=(), microphone=(), display-capture=(), geolocation=()"
\t\treverse_proxy codecompass-web:8080
\t}
""" + END

def render(source: str) -> str:
    # The currently deployed site uses exactly one unindented host block,
    # including a rendezvous matcher and a final Meet catch-all. Refuse drift.
    matches = list(re.finditer(r"(?m)^(?:https://)?webrtc\.ananta\.de[ \t]*\{[ \t]*\n", source))
    if len(matches) != 1:
        raise ValueError("expected exactly one WebRTC HTTPS host block")
    start = matches[0].end()
    close = re.search(r"(?m)^\}[ \t]*$", source[start:])
    if close is None:
        raise ValueError("missing site closing brace")
    end = start + close.start()
    site = source[start:end]
    if START in site or END in site:
        if site.count(START) != 1 or site.count(END) != 1 or BLOCK not in site:
            raise ValueError("existing managed block differs")
        return source
    if re.search(r"(?i)codecompass", site):
        raise ValueError("unmanaged CodeCompass route already exists")
    if len(re.findall(r"(?m)^\t?\s*handle[ \t]*\{", site)) != 1:
        raise ValueError("expected one Meet catch-all handle")
    if "reverse_proxy webrtc-room-server:8080" not in site:
        raise ValueError("Meet upstream differs; inspect first")
    if "reverse_proxy rendezvous:5000" not in site:
        raise ValueError("rendezvous upstream differs; inspect first")
    return source[:start] + BLOCK + source[start:]

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.input.resolve() == args.output.resolve():
        parser.error("output must be a separate candidate, never the active file")
    args.output.write_text(render(args.input.read_text()), encoding="utf-8")

if __name__ == "__main__":
    main()
