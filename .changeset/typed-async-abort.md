---
'effector-refetch': minor
---

Discarded `startAsync` and `mutateAsync` calls now reject with `AbortError`. Use `isAbortError(error)` to read `error.reason` without parsing the message. Async effect failure types now reflect the operation's declared error type plus `AbortError`. Timeouts remain request failures.
