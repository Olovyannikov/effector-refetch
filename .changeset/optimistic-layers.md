---
'effector-refetch': minor
---

Share optimistic edits per query, key and fork. Parallel mutations now settle by run identity in start order, including calls with identical params. Resetting the target detaches pending edits. Successful writes clear the target query's cache namespace.

Use the optional `isApplied` predicate to recognize an insert already present in a refreshed snapshot. Keep callbacks pure because edits can be replayed. `commit` receives the mapped mutation result. SSR transfers the confirmed snapshot without pending edits.
