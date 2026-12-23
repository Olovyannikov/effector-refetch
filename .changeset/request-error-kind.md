---
'effector-refetch': minor
---

Use `RequestError.kind` to distinguish HTTP status errors, rejected fetches, timeouts, JSON parsing, body reads and other request failures. `isHttpError(error, 404)` now narrows the status to `404`. Original exceptions are available locally as `cause` when present. SSR preserves the classification and omits the cause and response data.

A raw string thrown by a handler, such as `'timeout'`, is now classified as a request failure. The timeout guard still recognizes `new RequestError(message, { reason: 'timeout' })`.
