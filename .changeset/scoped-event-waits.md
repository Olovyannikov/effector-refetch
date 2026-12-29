---
'effector-refetch': patch
---

Scoped focus, reconnect, network barrier and abort listeners now share one wait for the scope to settle. Repeated events no longer accumulate callbacks while another request waits at a barrier. Each event still fires immediately and refreshes follow the query's concurrency policy.
