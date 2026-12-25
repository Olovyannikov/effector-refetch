---
'effector-refetch': patch
---

Restore `$initialError`, `$nextPageError` and `$previousPageError` independently when hydrating an infinite query. Each uses the same public error fields as `$error`. A successful load at the opposite end of the feed no longer makes a retry prompt disappear during hydration.
