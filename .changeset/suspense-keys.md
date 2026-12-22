---
'effector-refetch': minor
---

Isolate React `useSuspenseQuery` reads by scope, query and parameters. Siblings with different keys can now run concurrently, even under the default `TAKE_LATEST` policy. A cancelled read can retry without waiting for the old transport.

If components should share a request, pass equivalent JSON-compatible public and mapped params. Automatic starts now run in a microtask. Use `query.$data` or `useQuery` for the query's single shared view. Hydrated reads load again when the snapshot omits params or a dynamic source supplies mapped params.
