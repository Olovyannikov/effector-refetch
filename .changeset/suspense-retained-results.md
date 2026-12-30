---
'effector-refetch': patch
---

React's `useSuspenseQuery` now keeps a retained result up to date while another key delays the first render. A matching refresh can replace the result or send an error to the Error Boundary. Reads that join a manual request share the same wait for scope settlement as automatic loads.
