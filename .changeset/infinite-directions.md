---
'effector-refetch': minor
---

Infinite queries can now fetch the next and previous pages concurrently. Repeated cursors in flight or already retained in the window are skipped. Use the directional loading and error stores to drive each control independently. If a `maxPages` eviction removes the boundary of an outstanding request, its late result is ignored to keep the window contiguous.
