---
'effector-refetch': patch
---

Fix `query.cache.write` hanging on Effector 23.0.0 when a contract uses synchronous or asynchronous `parse`. Writes finish in the calling scope, validate the parsed result and store the original response.
