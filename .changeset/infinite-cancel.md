---
'effector-refetch': minor
---

Infinite queries now expose `cancel()` directly and through `useUnit(feed)`. It stops page loads, prefetch and window reloads in the current scope while keeping the selected params, loaded pages and cursors. Use `reset()` to clear the feed as well.
