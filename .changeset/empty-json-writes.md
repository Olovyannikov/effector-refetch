---
'effector-refetch': patch
---

Return `null` for HTTP 204 and 205 in JSON effects, queries and mutations. Include `null` in the response type and contract for endpoints that can return these statuses. Malformed JSON and body read failures now stop retries and preserve the original exception in `RequestError.cause`. A failed contract or validator no longer repeats a successful JSON write.
