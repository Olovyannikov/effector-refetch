---
'effector-refetch': minor
---

Queries and mutations expose `$inFlight` for the number of outstanding accepted calls and `$fetching` for active effect execution. Queued and deduplicated calls each count once. Retries reuse their reservation. `$pending` stays true while `$inFlight` is positive, including barrier waits and retry delays. Prefetch and discarded attempts are excluded.

The fields are also available through query state, `useUnit` and the React, Vue and Solid query helpers. Add `inFlight: 0` and `fetching: false` to hand-written initial `QueryState` fixtures.
