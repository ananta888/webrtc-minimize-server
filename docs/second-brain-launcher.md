# Private Second Brain launcher (R1f)

The authenticated Meet menu entry "Second Brain" is independent of room
membership. Direct URL: https://webrtc.ananta.de/?section=second-brain.
Unauthenticated visitors see the login action only. After login, the
launcher opens the existing private Framework vault at
http://127.0.0.1:17696/ in a new tab; the local vault retains its own
authorization/unlock. It does not import the Meet session or credentials.
Remote capture uses an explicit device-local HTTPS root tailnet address
(one device label and one tailnet label under ts.net, standard HTTPS or
port 9443), stored in this browser under the current identity only. No
query/path/fragment/credentials, arbitrary public origin, background
network request, hidden upload, room messages or vault API proxy. Both
links use no opener/referrer. The user's actual tailnet address is never
hardcoded or persisted on the public server.

Private capture must be served from the user's own tailnet, only the
capture shell, not the vault API. Never enable public Funnel. The
private PWA creates client-encrypted packages and local queued state;
a powered-off Framework cannot serve a first-time launch and Tailscale
alone does not establish cloud delivery or background sync. The local
vault/companion owns durable import, OCR, index/citations and device
authorization. Meet launcher is not a data plane for letters.

## Verification and release

- 4 focused frontend tests (launcher URL validation and existing Pair
  packet authorization), Angular production build.
- 5 regression checks: isolated real authenticated launcher desktop
  Chromium and mobile 390px Firefox; no room connection, no private
  address probed, invalid address rejected, valid synthetic address
  persisted and removed, protected unauth view; existing actual Pair
  consent and presenter-follow tests plus static upgrade/rollback.
- Actual public authenticated Chromium 1320 and Firefox 390 passed
  with one temporary roleless Keycloak identity; no automatic private
  network requests and no page errors, synthetic account removed.
  Actual local Framework 17696 and static capture 17698 both HTTP200;
  mobile physical access still awaits private Serve enablement.
- R1f atomic static rollout added one, retained 63 assets; no restart
  of Meet backend, Keycloak, CodeCompass R17b web/R15 API.
  Exact public index SHA256 a4600fecbaf972fa07b8a4734adb1775a3d65581226d125e9ccf2b3c4d6d9d01,
  main-5BJPAXKD.js, reusable image webrtc-minimize-server:second-brain-r1f-20261227
  (99adc1d58b9b). Exact R1e rollback SHA256
  7f2736e1bc531fe99d82f455c78fcb5b2a2b394a6f83a9304dbcc765e9941987
  in /app/.cc-stage-r1f/old-index.html. Existing atomic fenced rollback
  command uses the R1f stage, original index preserved and prior
  content-addressed assets retained.
