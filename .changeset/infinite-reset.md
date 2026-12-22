---
'effector-refetch': patch
---

Keep infinite query pages, errors, loading flags and SSR snapshots aligned with the last accepted filter. A dropped `TAKE_FIRST` start preserves the current window. Reset immediately clears pending work, including queued pages, retries and barrier waits. A new selection interrupts `prefetch` and `refetchAll`. Both background paths now honor the configured per-attempt timeout.
