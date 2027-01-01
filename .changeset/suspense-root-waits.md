---
'effector-refetch': patch
---

React's `useSuspenseQuery` now ignores updates from other Effector forks while suspended without a Provider. Resets, source changes, enablement and barrier updates in another fork no longer cause extra root renders or `mapParams` calls.
