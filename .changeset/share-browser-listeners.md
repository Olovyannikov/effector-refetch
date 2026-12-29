---
'effector-refetch': patch
---

Overlapping `refetchOnWindowFocus` or `refetchOnReconnect` subscriptions now trigger one refresh per browser event for each query and scope. Each cleanup function releases only its own subscription. Removing the last listener leaves active requests running.
