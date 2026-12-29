---
'effector-refetch': patch
---

React, Vue and Solid `useQuery` now share a pending request when several components mount with `refetchOnMount` in the same scope. Both `true` and `'always'` leave manual requests running. A later mount can refresh again after success or failure.
