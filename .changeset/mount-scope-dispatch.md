---
'effector-refetch': patch
---

In React, Vue and Solid, unbound events now reach the root again after a `refetchOnMount` refresh succeeds or fails and the component's scope settles. Skipped refreshes add no wait. Accepted refreshes share one wait per busy scope with polling, browser listeners and React Suspense.
