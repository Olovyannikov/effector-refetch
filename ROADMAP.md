# Road to 1.0

[По-русски](./ROADMAP.ru.md) · [Track progress](https://github.com/Olovyannikov/effector-refetch/issues/119) · [Earlier milestones](https://github.com/Olovyannikov/effector-refetch/blob/257ebd7/ROADMAP.md)

The goal is a stable server state API for Effector. Keep the original `Effect` observable, isolate state
by default in each `fork`, and keep framework bindings optional. Applications own authentication policy,
routing and forms. A simple read should still fit in `createQuery({ effect })`.

This page describes planned work. Check the [changelog](./CHANGELOG.md) and [npm registry](https://www.npmjs.com/package/effector-refetch)
for features available in a published version.

## Fix correctness issues first

Track [release recovery](https://github.com/Olovyannikov/effector-refetch/issues/130) independently of engine changes. Every P0 fix needs a reproduction,
a regression test and a separate PR linked to its issue.

- Isolate [cache entries by scope and operation](https://github.com/Olovyannikov/effector-refetch/issues/131) and [validate prefetched and restored data](https://github.com/Olovyannikov/effector-refetch/issues/132).
- Keep [cancelled writes](https://github.com/Olovyannikov/effector-refetch/issues/133) behind a barrier from executing on unlock. Settle [each caller](https://github.com/Olovyannikov/effector-refetch/issues/134)
  independently and preserve [ordering through retries and cache reads](https://github.com/Olovyannikov/effector-refetch/issues/135).
- Avoid replaying [successful writes with empty responses](https://github.com/Olovyannikov/effector-refetch/issues/136) after JSON parsing fails.
- Bind [optimistic edits](https://github.com/Olovyannikov/effector-refetch/issues/137) to the correct record. Keep old pages and errors out of [reset feeds](https://github.com/Olovyannikov/effector-refetch/issues/138).
- Test [published types](https://github.com/Olovyannikov/effector-refetch/issues/139), [SSR settlement and hydration](https://github.com/Olovyannikov/effector-refetch/issues/140) and [distinct Suspense parameters](https://github.com/Olovyannikov/effector-refetch/issues/141).

## Delivery order

Version ranges guide planning. Ship compatible fixes in patches. Before 1.0, use minor releases for
incompatible changes with changesets, migration notes and English and Russian examples.

| Target    | Outcome                                                                                                                                                                                                                                                                                                                          |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.27.x    | Compatible P0 fixes                                                                                                                                                                                                                                                                                                              |
| 0.28–0.29 | [Lifecycle](https://github.com/Olovyannikov/effector-refetch/issues/120) and [concurrency](https://github.com/Olovyannikov/effector-refetch/issues/121) give every accepted run a single terminal outcome, including cancellation                                                                                                |
| 0.30      | [Cache v2](https://github.com/Olovyannikov/effector-refetch/issues/22) stores live entries in Effector with persistence adapters and explicit serialization                                                                                                                                                                      |
| 0.31      | [HTTP, errors and contracts](https://github.com/Olovyannikov/effector-refetch/issues/122) preserve parsed values and expose typed failure outcomes                                                                                                                                                                               |
| 0.32–0.33 | [Mutations](https://github.com/Olovyannikov/effector-refetch/issues/123) and [pagination](https://github.com/Olovyannikov/effector-refetch/issues/124) share execution and cancellation rules                                                                                                                                    |
| 0.34–0.35 | [SSR](https://github.com/Olovyannikov/effector-refetch/issues/126), [public types](https://github.com/Olovyannikov/effector-refetch/issues/127), [migration tooling](https://github.com/Olovyannikov/effector-refetch/issues/128) and [compiled migration fixtures](https://github.com/Olovyannikov/effector-refetch/issues/142) |

Extended [observers and hooks](https://github.com/Olovyannikov/effector-refetch/issues/125), selective cancellation, dynamic tags and additional pagination
modes are P2 enhancements. They can ship independently. Streaming SSR and RSC are deferred until after stabilization.

## Release criteria

Record evidence in the [1.0 readiness issue](https://github.com/Olovyannikov/effector-refetch/issues/129). Recheck the public API when these changes land.

- [ ] Close all P0 and P1 work and resolve critical defects.
- [ ] Freeze the public API and allow at least 30 days after the last incompatible RC change.
- [ ] Verify adoption in three projects or equivalent integration scenarios.
- [ ] Check supported Node.js, Effector and TypeScript versions, deterministic races, SSR, type contracts,
      minimal and full bundle sizes, performance and installation from the packed artifact.
- [ ] Verify migrations and executable examples. Snapshot English and Russian docs.
- [ ] Verify the release pipeline and obtain maintainer approval for the major release.
