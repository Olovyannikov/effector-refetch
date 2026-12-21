---
'effector-refetch': patch
---

Preserve query order across asynchronous cache reads and retries. Late cache results can no longer replace newer data under `TAKE_LATEST`. `TAKE_FIRST` stays busy during backoff and `QUEUE` finishes all attempts before starting the next request. Cancellation clears retry timers, and `$pending` stays true until the last active run settles or is cancelled.
