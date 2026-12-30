---
'effector-refetch': patch
---

Mounted React Suspense readers now display accepted refresh results for their own key in completion order under `TAKE_EVERY`. A slower request can stay pending while a faster response updates the view. Cancelling the remaining request keeps the latest result visible.
