---
'effector-refetch': patch
---

React, Vue and Solid `useQuery` and React `useSuspenseQuery` now reject a live query created with a different Effector runtime. This prevents a scoped refresh from writing to global state. Load the query, provider and hook through the same module system in each app. Server and client can still exchange serialized snapshots across ESM and CommonJS.
