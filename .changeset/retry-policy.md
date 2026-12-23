---
'effector-refetch': minor
---

Retries remain opt-in. A retry count now covers HTTP 408, 429, 500, 502, 503 and 504, network failures, timeouts and ordinary effect errors. Use a custom `filter` to opt into other HTTP statuses or read validation failures. JSON decoding failures and validation failures after a confirmed JSON write stay terminal.

Mutations no longer inherit retry counts from `createQueryFactory` or `$queryDefaults`. Set `retry` on each mutation that is safe to repeat or call `retry(mutation, options)`.

HTTP helpers expose `RequestError.retryAfterMs`. An eligible retry waits for the longer of the configured delay and the server's Retry-After value.
