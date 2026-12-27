import { createEvent } from 'effector';
import { createInfiniteQuery, update } from 'effector-refetch';

type Item = { id: string };
type Page = { items: Item[]; total: number };
const LIMIT = 2;

export function createOffsetFeed(load: (offset: number, limit: number) => Promise<Page>) {
  const insert = createEvent<Item>();
  const remove = createEvent<string>();
  const feed = createInfiniteQuery<void, number, Page>({
    handler: ({ pageParam }) => load(pageParam, LIMIT),
    initialPageParam: 0,
    getNextPageParam: ({ lastPage, lastPageParam }) => {
      const next = lastPageParam + LIMIT;
      return next < lastPage.total ? next : null;
    },
  });
  const $items = feed.selectItems((page) => page.items, { dedupeBy: (item) => item.id });

  update({
    query: feed,
    on: insert,
    fn: ({ data, payload }) => {
      const [first, ...rest] = data;
      if (!first) return data;
      return [{ ...first, items: [payload, ...first.items] }, ...rest];
    },
  });
  update({
    query: feed,
    on: remove,
    fn: ({ data, payload }) =>
      data.map((page) => ({ ...page, items: page.items.filter((item) => item.id !== payload) })),
  });

  return { feed, $items, insert, remove };
}
