---
'effector-refetch': minor
---

Contracts can now transform responses. Use `createContract({ parse })` with a synchronous value or a promise. The parser receives the raw response and `{ signal }`. Validation, mapping and the visible result use the decoded value. The original effect, cache and fallback input stay in the raw response type.

The Zod, Standard Schema, runtypes, io-ts, superstruct and typed-contracts adapters now use their decoded outputs. Zod and Standard Schema support asynchronous validation. If you already perform the same conversion in `mapData`, remove it or use a legacy `isData` contract to retain the original value. Parser failures surface as `ValidationError`. Returning `undefined` fails validation, so use `null` for an empty result.
