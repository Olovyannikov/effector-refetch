---
'effector-refetch': patch
---

React's `useSuspenseQuery` now releases saved results when independent readers finish loading at different times, even if the first component unmounts before the second one finishes. Returning to an earlier key no longer displays stale data from the render retry window.
