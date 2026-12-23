# Cache benchmarks

**Keep the limits opt-in.** With 2,000 distinct keys, limiting a dedicated adapter to 100 entries
cut the SSR payload by 95% and served all 100 recently used keys from cache. Scanning the same
2,000 keys again in ascending order triggered 2,000 handler calls. Each miss evicted a key before
the scan reached it. Choose a limit based on how many keys users revisit.

## Reproduce

Run `pnpm bench:cache` from the repository root. It builds the package and runs
`scripts/bench-store-cache.mjs` with garbage collection exposed. After a build, CI runs
`node scripts/bench-store-cache.mjs --check` with 100 and 101 keys. Only deterministic behavior
is asserted. Time and memory vary by machine.

The benchmark compares three configurations using one named query per test and a fresh fork per run.

- `store+SSR` uses the automatic cache with `serialize: true`. Cache transfer is off by default.
- `adapter` uses an unbounded `inMemoryCache()` for comparison with the same storage implementation.
- `candidate` uses `staleAfter: 30_000` and `inMemoryCache({ maxAge: 300_000, maxEntries: 100 })`.
  These limits apply to an adapter instance. Sharing it across queries shares the capacity.

## Sample results

Apple M3 Pro, Node 24.11.1, Effector 23.4.4. Medians of five runs after a 300-key warm-up
for each configuration. The order rotates between runs. Each handler returns an ID and a new
1 KiB ASCII string. All passes use sequential `allSettled(query.prefetch, …)` with a local handler.
A real network would add latency to misses.

| Policy      | Keys | Retained | Heap KiB | JSON bytes | Fill ms | Hot ms | Scan ms | Scan calls |
| ----------- | ---: | -------: | -------: | ---------: | ------: | -----: | ------: | ---------: |
| `store+SSR` |  100 |      100 |      124 |     111612 |    3.22 |   1.30 |    0.95 |          0 |
| `adapter`   |  100 |      100 |      125 |     111603 |    2.78 |   0.92 |    0.83 |          0 |
| `candidate` |  100 |      100 |      122 |     111603 |    2.89 |   0.92 |    0.88 |          0 |
| `store+SSR` | 1000 |     1000 |     1167 |    1117812 |   52.31 |   0.83 |    8.15 |          0 |
| `adapter`   | 1000 |     1000 |     1212 |    1117803 |   26.49 |   0.82 |    8.06 |          0 |
| `candidate` | 1000 |      100 |      126 |     111823 |   27.71 |   0.86 |   26.85 |       1000 |
| `store+SSR` | 2000 |     2000 |     2317 |    2237812 |  142.94 |   0.78 |   15.31 |          0 |
| `adapter`   | 2000 |     2000 |     2410 |    2237803 |   50.56 |   0.78 |   15.12 |          0 |
| `candidate` | 2000 |      100 |      113 |     112023 |   52.14 |   0.85 |   51.15 |       2000 |

- **Fill** loads distinct keys into an empty cache. Heap is the change in V8 heap usage after forced
  collection before and after fill. It includes runtime overhead and can fluctuate. JSON bytes measure
  the uncompressed UTF-8 snapshot before replay, using `serialize(scope)` in a `values` field plus
  `cache: dehydrate(adapter)` for adapters.
- **Hot** repeats the last 100 keys at one second. No handler ran in this pass.
  **Scan** repeats all keys from the first at two seconds. The table counts handler calls during that scan.
  Across all three passes the public `query.$state.updates` subscription fired zero times.
- The script advances `Date.now()` for cache age and uses `performance.now()` for elapsed time.
  On a client restored from the fill snapshot, all 100 recent keys hit at 29,999 ms. At 30,000 ms,
  prefetching them again triggered 100 handler calls with the candidate and zero with either baseline.

## Expiry and SSR

A separate restored client checks the original timestamps without refreshing the data.
At 299,999 ms the candidate entry is stale but readable. At 300,000 ms the adapter removes it
on access. Calling `dehydrate` before that read still includes the expired record.
A five-minute `maxAge` alone cannot bound the snapshot or guarantee deletion at logout.
Use [explicit cleanup on session changes](/recipes/groups-and-cache#group-reset).
