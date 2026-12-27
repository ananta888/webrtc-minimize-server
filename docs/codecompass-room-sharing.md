# CodeCompass room sharing and follow (R1b)

In an existing Meet room, any human participant can paste the canonical
CodeCompass public link into chat. Only the exact HTTPS viewer path and
supported view fragments are linkified; other text remains plain text.
Opening is always a receiver action. The link never contains an API key,
account token or profile. This is a shared view, not shared model memory.

The dedicated CodeCompass room tab stays hidden outside its own section. The current presenter (or room owner if no presenter is assigned) can
explicitly open a fresh same-origin viewer and share only its supported
navigation fragment. Other humans opt in to follow in their own new
window. The parent polls only the public URL; never the viewer DOM, chat,
storage, secrets or browser capture APIs. A participant changing their
own followed view stops follow. Role/membership/overlay loss, leave,
popup navigation away/close, explicit stop or heartbeat expiry revoke the
share. Messages use the existing encrypted event overlay with current
room, paired authenticated origin identity, membership epoch and sequence
checks. There is no new signaling or server persistence. Machine peers
receive no view operations.

Tests: public URL parser and overlay authorization/replay cases, isolated
two actual Chromium and two Firefox contexts over Meet peer chat/overlay and the R11
viewer HTML (via CC_VIEWER_HTML); selected lemma in follower, explicit stop,
sender leave, no capture or automatic opener. Separate watermark test
confirmed the existing bpmn.io link unobstructed at 390/1320 pixels.
The browser-agent RoomLink described in CodeCompass is a distinct follow-up:
no distributed model execution is claimed here.

Production base is webrtc-minimize-server:fullscreen-fill-20261108,
label revision 1757fb6be8a3011c32971842145fe4c32b548ce7. The actual
frontend/src and src trees are identical to the current source base
307e982. Only static browser assets change. Derived reusable image:
webrtc-minimize-server:codecompass-share-r1b-20261227, no backend changes.
For an interruption-free deployment add new content-addressed assets
first, retain existing compatible assets and atomically replace index.html
last. Existing byte collisions in three text assets differ only by CRLF;
retain the existing bytes. Preserve the old index in an exact backup.
Rollback atomically restores that index; old chunks remain intact.
Use the derived image for future recreation through the existing deployment
path. Do not remove old assets while clients may reference them.

## Live deployment 2026-12-27

The full Node suite run had 7 failures: one isolated CLI child warning (fixed, 37/37), six native source authority/consent timeouts. All six reproduced against the exact previously deployed revision 1757fb6 and old public frontend in isolated tests, including native source director, two-source audio and handoff/chaos. These are pre-existing, not a clean global gate. CodeCompass link/follow two-peer Chromium and Firefox tests passed; the changes do not touch native source authority or server code.

The staged release was applied atomically without restarting Meet. Added 2 content-addressed assets, retained 62; live index SHA256 60c8a16ba8bb3bcc2e901c07b81d009f93f43f8460e7e48595efddf103cf8646, old exact backup SHA256 7004639296d454a4eb6e663b6cd9f9ba7f77b95a814c53bb7f41efb0d0be4570. Public HTTPS returned the new index and main-ABR5GOCQ.js; CodeCompass API and 19,287-article Wiki remained available. Meet and CodeCompass API containers unchanged. The derived image is the reproducible recreation target. Authenticated two-person public-room acceptance and peer-agent RoomLink remain open; do not claim those validated.
