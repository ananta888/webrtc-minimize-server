# coturn TTL fix (19.11.2026)

**Symptom:** Participants in different networks did not get each other's audio, video or chat
(peer chat runs over DataChannels, so it fails together with the PeerConnection).

**Cause:** coturn 4.17.0 (`ananta-public-coturn-1`, host network) answered STUN/TURN on UDP 3478
with **IP TTL 1** (seen with `tcpdump -v udp src port 3478` on `ens3`). Such packets die at the
first router, so no answer ever left the data centre:

- no browser learned its public address (no `srflx` candidates),
- TURN over UDP failed; only TURN over TCP/TLS (5349) worked, and only after the staged
  `INFRASTRUCTURE_TURN_FALLBACK_MS`.

Security lists (OCI), firewalld and the relay port range were fine (a plain UDP echo on 49200
answered). coturn copies the TTL of relayed packets onto its sockets (TTL propagation); a TTL of
1 apparently stayed on the 3478 listener. A restart cleared it temporarily.

**Fix on the host:** an nftables rule in its own table forces TTL 64 on everything coturn sends
from UDP port 3478, applied at boot by a oneshot unit:

```
sudo cp coturn-ttl-fix.nft /etc/nftables/
sudo cp coturn-ttl-fix.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now coturn-ttl-fix.service
```

**Check from any client:** a STUN binding request to `webrtc.ananta.de:3478/udp` must be
answered (e.g. `live-change/scripts/check-stun.py`).

**Why `ananta-coturn-watch` did not notice:** it probes `127.0.0.1:3478`. Over loopback the TTL
does not matter, so the answers arrived and the probe stayed green while every external client
got nothing. Only a probe from outside the host (another network) sees this class of failure.
