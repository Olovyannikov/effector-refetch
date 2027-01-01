---
'effector-refetch': patch
---

React's `useSuspenseQuery` now releases the previous observer and cancels retained result timers immediately on `query.reset()` in the affected scope. Repeated resets no longer accumulate subscriptions while React waits for another resource.
