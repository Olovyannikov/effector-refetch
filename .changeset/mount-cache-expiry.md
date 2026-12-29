---
'effector-refetch': patch
---

React, Vue and Solid now check the cache deadline when a component mounts with `refetchOnMount: true`. Data that expires after a successful read or hydration refreshes with the last query parameters in the component's scope.
