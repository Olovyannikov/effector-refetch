---
'effector-refetch': patch
---

Keep the original request failure and readable HTTP status when a client exception has throwing getters. An inaccessible response body no longer triggers a retry for an otherwise terminal 404. Missing, unreadable or non-string messages fall back to `Request failed`. Disabling normalization still passes through the original rejection.
