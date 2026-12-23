---
'effector-refetch': minor
---

Use `query.setData` to replace confirmed data and `query.updateData` to transform it in the current Effector scope. Both events are available through `useUnit(query)` and the React, Vue and Solid `useQuery` helpers. They preserve pending optimistic edits and leave cached responses untouched. Existing `setQueryData` calls still work. The old `query.__.setData` and `query.__.updateData` aliases are deprecated.

TypeScript now checks writes against the exact data type. If you annotate a query with non-null `initialData`, prefer `typeof query` or pass the exact data type as the fifth `Query` parameter. A nullable annotation would allow unsafe writes.
