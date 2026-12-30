---
'effector-refetch': patch
---

After an automatic React `useSuspenseQuery` load succeeds or fails and the Provider's scope settles, unrelated unbound events now reach the root again. Concurrent reads share one wait with browser listeners and polling in the same scope.
