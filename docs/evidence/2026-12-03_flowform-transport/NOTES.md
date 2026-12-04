# 2026-12-03 · flowform-server transport (M0-D)

Against a local flowform-server (`feat/local-dev-server`, `seed-dev`, dev sign-in, its own
data dir and port; stopped afterwards). Counts only, no content, no tokens.

## Headless check, first run (fresh seed)

```
client version 0.3.0, room dev-every-kind
signed in: viewer, editor (tokens not shown)
layout epoch 1 (writes_held=false)
viewer: Welcome (0 peers, lease Plane { epoch: 1, read_only: true })
viewer synced: 7381 bytes (v2), 2 roots
  root boards                   undefined entries=2     length=0
  root primitives               undefined entries=18    length=0
  clients in state: 2, widest client id 4260621510 (32 bits; fits u32: true)
editor: Welcome (1 peers, lease Plane { epoch: 1, read_only: false })
viewer received a live DocUpdate from the editor: 76 bytes; scratch key present: true
fresh: Welcome (2 peers, lease Plane { epoch: 1, read_only: true })
viewer DocUpdate: editor received 0 update(s) in 3 s; in a fresh sync: false; viewer socket still open: true
editor's probe in a fresh sync: true
viewer: Ended(Closed)
editor: Ended(Closed)
fresh: Ended(Closed)
OK
```

Server log: one `dropping doc update from viewer`. A second run also shows the scratch root
from the first (`m0d_scratch entries=1`, 3 roots, 3 clients) and passes the same way.

## yjs interop (`test/flowform-yjs.test.ts` on the dumped sync)

```
yjs: boards(entries=2 length=0), primitives(entries=18 length=0); 2 clients, widest id 4260621510; v1 decode of the same bytes matches: false
```

yjs 13.6.33 `Y.applyUpdateV2` gives the same roots and counts as yrs 0.28.0; `Y.applyUpdate`
(v1) on the same bytes throws nothing and yields an empty doc.

## Reconnect (`--watch 30`, server stopped at ~3.7 s, started again a few seconds later)

```
   0.0s status Live
   0.0s synced 7441 bytes; boards(…entries=2), m0d_scratch(…entries=1), primitives(…entries=18)
   3.7s status Reconnecting { delay: 0ns, error: "closed 1012: server restarting" }
   3.7s status Reconnecting { delay: 1s, error: "IO error: Connection refused (os error 61)" }
   4.7s status Reconnecting { delay: 2s, … }
   6.7s status Reconnecting { delay: 4s, … }
  10.7s status Live
  10.7s synced 13 bytes; (same roots and counts)
```

The resync after the restart is 13 bytes: the state-vector diff, nothing missing.
