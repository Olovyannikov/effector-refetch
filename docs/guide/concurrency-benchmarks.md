# Concurrent query benchmarks

With 1,000 overlapping reads across ten keys, `cache: true` ran the handler ten times.
All 1,000 callers received their own key as the result. With 1,000 distinct keys, every
policy ran the handler 1,000 times and the uncached batch finished fastest in this sample.

## Reproduce

Run `pnpm bench:concurrency` from the repository root. It builds the package and runs
`scripts/bench-concurrency.mjs` against its ESM entry. Each batch starts with an empty
cache in a new Effector scope. The script calls `startAsync` for all keys in round-robin
order under `TAKE_EVERY`. It holds all handlers open until the next event loop turn so
no completed response can serve a later caller.

| Policy       | Query setting              | Handler executions per batch |
| ------------ | -------------------------- | ---------------------------- |
| `uncached`   | `cache: false`             | One per caller               |
| `cached`     | `cache: true`              | One per distinct key         |
| `dedupe off` | `cache: { dedupe: false }` | One per caller               |

These counts apply to ordinary starts in the same scope and concurrency lane.
See [sharing in-flight reads](/api/queries#sharing-reads) for forced refreshes, retries
and cancellation. The [cache benchmark](/guide/cache-benchmarks) measures reuse after a response arrives.

## Sample results

Median batch time in milliseconds on an Apple M3 Pro with Node.js 24.11.1 and Effector 23.4.4.
Each policy warms up with 100 callers across ten keys. The script rotates the order of the
three policies over five measured runs per scenario.

| Callers | Keys | Uncached, ms | Cached, ms | Dedupe off, ms |
| ------: | ---: | -----------: | ---------: | -------------: |
|     100 |    1 |        12.64 |       5.04 |          15.45 |
|     100 |   10 |        13.70 |       5.89 |          16.00 |
|     100 |  100 |        13.50 |      17.37 |          16.57 |
|    1000 |    1 |       139.74 |      45.69 |         168.07 |
|    1000 |   10 |       145.85 |      48.19 |         177.71 |
|    1000 | 1000 |       140.08 |     216.65 |         189.07 |

Timing starts before the first call and ends once all promises resolve. It includes local
cache work and the wait for the next event loop turn. The handler simply returns the key.
Network latency and server load in an application can change the relative costs.

## CI checks

After building, run `node scripts/bench-concurrency.mjs --check`. CI uses 101 callers with
one, ten and 101 keys so the ten-key groups have unequal sizes. Before releasing the handlers,
the script records `query.$inFlight` and `query.effect.inFlight` separately. It checks both
counts, executions per key, every caller's result and the return to idle. Timing has no pass threshold.
