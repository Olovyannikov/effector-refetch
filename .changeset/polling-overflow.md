---
'effector-refetch': patch
---

Pause polling when `refetchInterval` exceeds 2,147,483,647 ms, including `Infinity`. These delays could overflow into a one-millisecond refresh loop. Setting a supported interval in the store resumes polling with the latest params.
