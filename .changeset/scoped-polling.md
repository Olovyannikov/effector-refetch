---
'effector-refetch': patch
---

After a fork finishes an asynchronous polling refresh and settles, unrelated unbound events now reach the root again. Polling timers stay independent per fork and share one pending wait with browser and abort listeners while the fork is busy.
