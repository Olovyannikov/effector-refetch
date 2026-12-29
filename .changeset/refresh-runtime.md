---
'effector-refetch': patch
---

`keepFresh`, `refetchOnWindowFocus` and `refetchOnReconnect` now reject a live query from a different Effector runtime before setting up triggers or browser listeners. Use the same Effector instance for the query and its refresh helpers. Server and client builds can still exchange serialized snapshots.
