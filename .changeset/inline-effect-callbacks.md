---
'effector-refetch': patch
---

Infer callback inputs from inline `createEffect` calls in `createQuery`, `createMutation` and both `createQueryFactory` methods. TypeScript now checks `mapData`, `validate` and `mapError` against the same types as with a separately declared effect.
