---
'effector-refetch': patch
---

React's `useSuspenseQuery` preserves a shared result when one component unmounts while another is still waiting for a second key. The remaining component can display the latest result or report a refresh error without starting a duplicate request.
