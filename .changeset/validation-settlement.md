---
'effector-refetch': patch
---

Settle queries and mutations when a validator or contract throws a value whose message cannot be read or formatted. The resulting `ValidationError` retains the original cause and rejected input. Queued runs can proceed and joined callers receive the same failure.
