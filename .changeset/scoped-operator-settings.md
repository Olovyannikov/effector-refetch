---
'effector-refetch': minor
---

Standalone operators now read retry counts, timeouts, debounce delays and cache freshness from the active scope. Pass a number to keep a fixed setting. The standalone concurrency strategy also accepts a store.

The latest setting replaces earlier inline or standalone stores. Replacing a cache detaches its old purge event. Include the event again in the replacement config to keep clearing that cache.
