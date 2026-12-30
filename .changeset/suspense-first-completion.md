---
'effector-refetch': patch
---

React's `useSuspenseQuery` now wakes on the first matching completion when requests overlap before the initial render commits. A slower request can finish independently, and manual `startAsync` callers still receive their own results.
