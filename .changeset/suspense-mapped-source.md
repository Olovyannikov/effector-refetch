---
'effector-refetch': patch
---

React `useSuspenseQuery` now retries a suspended first read when its `source` changes. A different mapped key can load before the earlier request finishes. An unchanged key reuses the pending request, and manual callers still receive their own results.
