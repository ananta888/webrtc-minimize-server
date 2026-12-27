# CodeCompass: separate deployment on the existing Meet host

Coordination: https://github.com/ananta888/codecompass/issues/1

This is **routing preparation**, not a deployment or an application implementation.
The application workstream must publish the actual build, configuration, migration,
and container contract before activation. A 200 containing Meet HTML is not success.

## Routing contract

- Existing `webrtc.ananta.de` site and its rendezvous/Meet catch-all stay intact.
- `/codecompass/api` and `/codecompass/api/*` go to `codecompass-api:8080`;
  `/codecompass/` and descendants to `codecompass-web:8080`, original path preserved.
- Bare `/codecompass` redirects to the trailing slash. Angular base href is
  `/codecompass/`. Static asset and client-side deep link behavior belongs to the SPA.
- This is a separate app; no local inference, GPU access, or Meet restart.
- Do not use the historical production compose script to update Meet for this task.
- Use the existing Caddy server and existing Keycloak realm `ananta`, with dedicated
  client/audience and scoped redirects. Do not edit the existing Meet client.
- Use distinct least-privilege services, no public host ports, and persistent
  app data. Build and test on WSL, not on the resource-constrained public server.
  Pin tested images by digest and confirm actual free memory, disk and architecture.
- Community keys are **disabled by default**, budgets zero until explicitly
  configured. A configured provider key alone must not enable service; enforce
  per-user and per-group spend/token/concurrency reservation before calling upstream.
  BYOK stays ephemeral, no artificial delay. Secrets never in git, images, logs,
  browser bundles, query strings, or general backup archives.
- Preserve the www artifact while offering explicit allowlisted learning/voice
  preference import. Different origins cannot share localStorage automatically.

## Candidate generation

```sh
python3 infra/codecompass/render_caddy.py /path/to/active/Caddyfile /path/to/isolated/candidate
cd infra/codecompass && python3 -m unittest -v
```

The renderer refuses unexpected live site structure, drift of the managed block,
or a conflicting existing route. Inspect and validate the **entire** candidate
with the actual Caddy version. Do not apply a candidate while upstream services
are absent, unhealthy, or their contract is unverified. Confirm API identity and
JSON readiness, SPA assets, and exact upstream names on the Caddy network.

## Rollout and rollback procedure

1. Capture live Meet baseline: HTTPS root, /healthz, /readyz, /config, and signaling
   upgrade. Record Caddy version, exact image digests, existing network, running
   container IDs, config digest. Never record authorization headers or secrets.
2. Build tested independent SPA and gateway images off-host. Prepare isolated
   persistence, a dedicated DB account if required, backup any affected DB data,
   install secret-file references as protected operator-owned files. Do not enable
   paid access. Confirm the existing Meet/Keycloak containers are not replaced.
3. Deploy candidate services without public host ports, verify their readiness on
   the intended network. Use a single deployment lock. Validate the entire rendered
   Caddy candidate before any change, with the original config backed up mode 0600
   outside Git. Ensure no concurrent config drift (compare digest again).
4. The active deployment bind-mounts a single Caddyfile. Do not assume atomically
   renaming its host path updates the live container's file inode. Preserve the
   mount inode when writing the already validated candidate; verify the container
   sees exactly the candidate bytes, then use Caddy's graceful reload, not restart.
   Keep the backup until real post-deploy verification passes. If a change or
   verification fails, restore the original backed-up bytes in place, validate,
   gracefully reload, verify Meet baseline, and stop only the candidate app
   services. No volume deletion and no other project/container changes.
5. Test actual public HTTPS CodeCompass routes, content-types and deep links,
   wrong/expired/missing tokens, PKCE flow, role/group isolation, profile persistence,
   browser model and LoRA, BYOK, community fail-closed, quota reservation and test
   doubles, voice selection/fallback, mobile viewport and real-device limitations.
   Real paid provider requests require authorized limits; otherwise report skipped.
   Check Meet root, health, readiness, config and signaling unchanged. If a live
   room test needs a test account or user participation, explicitly report it.
6. Record exact deployed revisions vs tests and rollback evidence. Do not describe
   a mocked or skipped test as a verified production capability.

This preparation is deliberately independent of the app implementation and does
not add or replace the existing identity infrastructure.

### Actual host route operator

```sh
# on the verified Caddy host, as an authorized operator
python3 activate_caddy.py --config /operator/active/Caddyfile
# only after the real gateway and UI are healthy:
python3 activate_caddy.py --config /operator/active/Caddyfile \
  --backup-dir /operator/protected/codecompass-rollback \
  --expected-sha256 <printed-baseline-digest> --apply
```

Check mode validates the live file and baseline without changing anything.
Apply mode requires exactly the baseline SHA, validates the upstream before
changing routing, performs a graceful reload, verifies public CodeCompass identity
and unchanged Meet root/config/health, and restores the backed-up bytes on failure.
API health contract required by this tool: JSON service `codecompass-api`, status
`ok` or `ready`. Confirm with the application build first.
