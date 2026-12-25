---
'effector-refetch': minor
---

Infinite queries now default to `refetchPageParams: 'fresh'`. `refetchAll()` and tag invalidation follow fresh cursors from the first retained page and replace pages and params together. A missing cursor drops the obsolete tail. Set `refetchPageParams: 'stored'` on `createInfiniteQuery` to preserve the previous behavior for fixed offsets.
