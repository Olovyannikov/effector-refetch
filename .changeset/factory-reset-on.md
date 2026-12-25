---
'effector-refetch': minor
---

Add `resetOn` to `createQueryFactory`. An event, store update or effect call can trigger the existing scoped group reset. Pass a list to handle multiple session changes or use `logoutFx.done` to reset only on success. Reset cancels reads, restores their initial state and clears their caches. Mutations are unaffected.
