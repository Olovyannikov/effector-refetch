---
'effector-refetch': minor
---

Fallback results now emit `finished.recovered` and `inspect.recovered` with the mapped result, public params and `originalError` before `mapError`. Each recovered `settled` outcome also carries this error. The logger omits the raw cause.

**Migration** — Subscribe to `finished.recovered` for fallback results and handle the new `recovered` status in `finished.finally`. Recovery no longer fires `finished.done`, `finished.success` or downstream success triggers. Multi-source connections wait for a real result from every source.

The query still resolves `startAsync` and reports `$status` as `done`. Use `$recovered` or `recovered` on query state and bindings to identify substitute data, including after hydration.
