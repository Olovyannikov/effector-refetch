---
'effector-refetch': minor
---

Use `feed.selectItems(page => page.items)` to derive a flat item store from an infinite query. Pass `{ dedupeBy: item => item.id }` to keep the first occurrence of each key in the current window. Pages, cursors and async results stay unchanged.
