# Offset pagination

An offset counts positions in the **server list**. If the server returned two pages
of two items at offsets 0 and 2, the next request starts at 4. Inserting a draft
or hiding a row locally leaves that position unchanged.

## Pick the cursor that doesn't drift

Suppose the server still has `i0` through `i6` in order. Counting visible items
after an edit gives the wrong offset.

| Local edit                | Visible items | Request using the count | Request using offset 4 |
| ------------------------- | ------------- | ----------------------- | ---------------------- |
| Insert a draft at the top | 5             | `i5, i6` skips `i4`     | `i4, i5`               |
| Remove `i0`               | 3             | `i3, i4` repeats `i3`   | `i4, i5`               |

This example assumes the API returns exactly `LIMIT` items on every page except
the last and reports the total number of matching rows. Use
`lastPageParam + LIMIT` while it is below `lastPage.total`. If the server can
return shorter intermediate pages, use its next offset or [next URL](/recipes/infinite-query).

Save the model as `offset-feed.ts`.

<<< @/../examples/offset-feed.ts

## After a local insert or delete

The `insert` and `remove` events edit loaded pages only. They leave the page count,
server totals and `$pageParams` intact. Try this with a fixed list in place of the API.

```ts
import { createOffsetFeed } from './offset-feed.js';

const rows = Array.from({ length: 7 }, (_, i) => ({ id: 'i' + i }));
const { feed, insert, remove, $items } = createOffsetFeed(async (offset, limit) => ({
  items: rows.slice(offset, offset + limit),
  total: rows.length,
}));

await feed.startAsync();
await feed.fetchNextAsync();
insert({ id: 'draft' }); // or remove('i0')
await feed.fetchNextAsync();

console.log(feed.$pageParams.getState()); // [0, 2, 4]
console.log($items.getState().map((item) => item.id)); // draft, i0, i1, i2, i3, i4, i5
```

Keep a page even if the last item on it was removed. If an `update` patch reduces
three pages to one, `$pageParams` shrinks from `[0, 2, 4]` to `[0]`.
A subsequent `refetchAll` only reloads that one page.

## Deduplicating overlapping pages

If the **server** inserts a row at the top after returning `i0, i1`, offset 2 now
returns `i1, i2`. The model uses `selectItems` with `dedupeBy` to show the first
copy of each ID. Both copies remain in `$pages`, and the next offset is still 4.

If the server deletes `i0` instead, offset 2 returns `i3, i4`. Deduplication
cannot recover the missing `i2`. Reload once the change is visible on the server.
A counter of local edits cannot tell you when the server applied a change or
whether it affected the rows before your next offset.

## `refetchAll` versus `start` on a reordered window

- **`feed.refetchAll()`** refreshes up to the number of retained pages, starting
  at the first retained offset. By default it computes subsequent offsets from
  fresh responses. Set `refetchPageParams: 'stored'` to replay the saved offsets.
  A successful refresh replaces the local edits from `update` in this example.
- **`feed.start()`** loads just offset 0 in this model. Use it to restart after
  a sort change or when you need rows before the first retained page. If you enable
  [window caching](/api/pagination), `start` can restore a cached window.

## When to ask the backend for a cursor

For a frequently reordered feed, prefer a server cursor based on a stable sort key
and a unique ID. Pass the returned cursor to the next request. This lets the server
continue after a specific row even when earlier positions change.
