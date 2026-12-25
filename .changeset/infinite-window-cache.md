---
'effector-refetch': minor
---

Opt into per-filter infinite query windows with `cache: { maxEntries: 5 }`. Returning to a retained filter restores its pages and cursors together. `maxPages` still limits each window. Entries are local to the Effector scope, stay out of SSR snapshots and are cleared by `reset()`. Use `refetchAll()` to refresh the selected window.
