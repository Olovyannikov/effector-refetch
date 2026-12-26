---
'effector-refetch': minor
---

Add `read` and `write` policies to `createQueryFactory` for regular and JSON operations. For example, use `read.concurrency: 'TAKE_LATEST'` for searches and `write.concurrency: 'QUEUE'` for saves. Individual operations override their policy, which overrides flat factory defaults. Configure retries explicitly on each mutation.
