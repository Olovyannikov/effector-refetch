---
'effector-refetch': patch
---

Preserve inherited factory options when an operation passes `undefined`. This keeps regular and JSON queries and mutations behind their configured barrier. Scoped `setQueryDefaults` patches also keep existing values for `undefined` fields. Explicit zero and false values still override defaults.
