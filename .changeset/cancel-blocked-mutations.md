---
'effector-refetch': patch
---

Prevent cancelled or reset writes from running when a barrier opens. Late completions cannot release a newer queue or overwrite its result.
