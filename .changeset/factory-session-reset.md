---
'effector-refetch': minor
---

Use `createQueryFactory().reset` on logout or account changes to cancel the factory's queries, restore their initial state and purge their cache namespaces in the calling scope. This includes prefetched and manually seeded entries. Mutations keep their state.

Purging a query now releases its waiting prefetches even when a barrier stays locked.
