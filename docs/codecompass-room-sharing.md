# CodeCompass room sharing and follow (candidate R1)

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
