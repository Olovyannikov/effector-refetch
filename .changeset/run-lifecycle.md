---
'effector-refetch': minor
---

Queries and mutations now expose `started` and `settled` events with a numeric `runId` and the original public params. Each call gets one terminal status of `done`, `fail`, `skipped`, `aborted` or `recovered`. Retries keep the same ID. Deduplicated calls share an outcome and keep separate IDs. Existing `finished.*` and `aborted` payloads stay unchanged.

Every start from the same clock is now processed separately. If a single Effector target list includes both `mutation.start` and its alias `mutation.mutate`, remove one to avoid submitting two writes.
