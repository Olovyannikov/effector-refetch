---
'effector-refetch': patch
---

React `useSuspenseQuery` now reuses the last matching success or failure when another key is loading at mount. This avoids a duplicate request and an unnecessary fallback for preloaded or hydrated data. The query's public pending state is unchanged.
