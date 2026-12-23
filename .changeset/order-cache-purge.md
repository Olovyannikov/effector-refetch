---
'effector-refetch': patch
---

Prevent late query, prefetch and superseded results from repopulating a purged cache. Query-driven purges wait for earlier adapter writes. Later reads and writes in the same namespace wait for cleanup. If removal fails, reads bypass that namespace until a successful purge. Pair the purge event with `query.reset` on logout to clear visible state and cancel active runs.
