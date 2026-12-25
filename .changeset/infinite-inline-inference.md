---
'effector-refetch': patch
---

Infer the page, filter and failure types in `createInfiniteQuery` callbacks when `createEffect` is written inline. Cursor callbacks now receive the same types as with a separately declared effect.
