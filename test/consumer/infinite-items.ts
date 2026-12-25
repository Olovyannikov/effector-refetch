import { createEffect, type Store } from 'effector';
import { useUnit } from 'effector-react';
import { createInfiniteQuery, type InfiniteQuery } from 'effector-refetch';

type Post = { id: string; title: string };
type Page = { rows: readonly Post[] };
declare function expectAssignable<T>(value: T): void;

const feed = createInfiniteQuery({
  effect: createEffect<{ params: string; pageParam: number }, Page>(),
  initialPageParam: 0,
  getNextPageParam: () => null,
});
const $posts = feed.selectItems((page) => page.rows, { dedupeBy: (post) => post.id });
expectAssignable<Store<Post[]>>($posts);
expectAssignable<Store<string[]>>(feed.selectItems((page) => page.rows.map((post) => post.title)));
function usePosts() {
  expectAssignable<Post[]>(useUnit($posts));
}
declare const arrays: InfiniteQuery<void, number, readonly number[]>;
expectAssignable<Store<number[]>>(arrays.selectItems((page) => page, { dedupeBy: (n) => n }));
// @ts-expect-error a selector returns an array
feed.selectItems((page) => page.rows[0]);
// @ts-expect-error the key function receives a Post
feed.selectItems((page) => page.rows, { dedupeBy: (post) => post.missing });
// @ts-expect-error a key must be a string, number or symbol
feed.selectItems((page) => page.rows, { dedupeBy: (post) => post });
// @ts-expect-error a derived store is read-only
$posts.setState([]);
