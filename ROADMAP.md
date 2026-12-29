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

The table shows the original planning ranges. [PR #147](https://github.com/Olovyannikov/effector-refetch/pull/147) groups changes for 0.28.0 separately from the 1.0 review.
Ship compatible fixes in patches. Before 1.0, use minor releases for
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

## 1.0 release candidate

The first candidate is [commit `d787a27`](https://github.com/Olovyannikov/effector-refetch/tree/d787a2709c7e7d16678800c93c9c6ed84de282e4).
Try the commit build in a test project with Effector 23 installed.

```bash
npm install https://pkg.pr.new/effector-refetch@d787a2709c7e7d16678800c93c9c6ed84de282e4
```

The preview still reports `0.27.0` in `package.json`. Check the URL in your lockfile to distinguish it
from the npm release. When [upgrading from 0.27.x](https://olovyannikov.github.io/effector-refetch/guide/migration#engine-access),
review retries, fallback subscribers, persisted data and hand-written `QueryState` objects.
Report regressions with the commit, import path and a small reproduction in [the readiness issue](https://github.com/Olovyannikov/effector-refetch/issues/129).

The freeze covers documented exports, public members and their behavior across
[all ten entry points](https://github.com/Olovyannikov/effector-refetch/blob/d787a2709c7e7d16678800c93c9c6ed84de282e4/test/public-api.md).
The signature report includes private helpers to expose changes to public types. Engine hooks under
`__` remain internal. Deprecated aliases are available during migration.

The maintainer accepts this baseline by merging the PR that closes [#305](https://github.com/Olovyannikov/effector-refetch/issues/305).
Count 30 full days from its UTC merge time. For an incompatible type or behavior change,
record the replacement commit, reason and UTC merge time in #129 and restart the interval.
Compatible fixes leave the current deadline unchanged. The major release requires a separate decision.

## Release criteria

[Candidate CI](https://github.com/Olovyannikov/effector-refetch/actions/runs/52486487421) and
[versioned docs](https://github.com/Olovyannikov/effector-refetch/actions/runs/52486487535) cover the checks below.
Record the final review in [#129](https://github.com/Olovyannikov/effector-refetch/issues/129).

- [x] Resolve tracked P0 and P1 implementation issues and review open critical defects.
- [x] Verify isolated requests, navigation and error handling in Vike, Next.js and TanStack Start.
- [x] Check supported Node.js, Effector and TypeScript versions, races, SSR, type contracts,
      bundle sizes, performance and installation from the packed artifact.
- [x] Verify migrations and executable examples. Build English and Russian docs for main and v0.27.0.
- [x] Verify the [publication and tagging pipeline](https://github.com/Olovyannikov/effector-refetch/actions/runs/50767480485).
- [ ] Complete the 30-day stability period for the accepted API.
- [ ] Recheck the final candidate for critical defects, compatibility, docs and release readiness.
- [ ] Obtain explicit maintainer approval for 1.0.
