import { allSettled, combine, createWatch, fork } from 'effector';
import { describe, expect, it } from 'vitest';
import { createInfiniteQuery, invalidateTag } from '../src';

type Page = { key: number; next?: number | null };
type Snapshot = { keys: number[]; params: number[] };
const snapshot = (pages: Page[], params: number[]): Snapshot => ({ keys: pages.map((p) => p.key), params });

async function setup(options: { maxPages?: number; refetchPageParams?: 'fresh' | 'stored' } = {}) {
  const calls: number[] = [];
  const prefixes: Snapshot[] = [];
  const responses = new Map<number, number | null | undefined | Error>();
  const feed = createInfiniteQuery<void, number, Page>({
    ...options,
    initialPageParam: 0,
    tags: ['cursor-feed'],
    handler: ({ pageParam }) => {
      calls.push(pageParam);
      const next = responses.has(pageParam) ? responses.get(pageParam) : pageParam + 1;
      if (next instanceof Error) throw next;
      return { key: pageParam, next };
    },
    getNextPageParam: ({ lastPage, allPages, allPageParams }) => {
      prefixes.push(snapshot(allPages, allPageParams));
      return lastPage.next;
    },
    getPreviousPageParam: ({ firstPageParam }) => firstPageParam - 10,
  });
  const scope = fork();
  await allSettled(feed.start, { scope });
  await allSettled(feed.fetchNext, { scope });
  await allSettled(feed.fetchNext, { scope });
  calls.length = prefixes.length = 0;
  const snapshots: Snapshot[] = [];
  createWatch({
    scope,
    unit: combine(feed.$pages, feed.$pageParams, snapshot),
    fn: (window) => snapshots.push(window),
  });
  return { scope, feed, calls, responses, snapshots, prefixes };
}

describe('refetchAll cursor consistency', () => {
  it('uses only refreshed prefixes and publishes pages and params together at the old window length', async () => {
    const { scope, feed, calls, responses, snapshots, prefixes } = await setup();
    responses.set(0, 42).set(42, 91).set(91, 100);
    await allSettled(feed.refetchAll, { scope });
    expect(calls).toEqual([0, 42, 91]);
    expect(prefixes).toEqual([
      { keys: [0], params: [0] },
      { keys: [0, 42], params: [0, 42] },
      { keys: [0, 42, 91], params: [0, 42, 91] },
    ]);
    expect(snapshots).toEqual([{ keys: [0, 42, 91], params: [0, 42, 91] }]);
    expect(scope.getState(feed.$isRefetching)).toBe(false);
    await allSettled(feed.fetchNext, { scope });
    expect(calls).toEqual([0, 42, 91, 100]);
  });

  it.each([null, undefined])('drops the obsolete tail when a cursor becomes %s', async (end) => {
    const { scope, feed, calls, responses, snapshots } = await setup({ refetchPageParams: 'fresh' });
    responses.set(0, 4).set(4, end);
    await allSettled(feed.refetchAll, { scope });
    expect(calls).toEqual([0, 4]);
    expect(snapshots).toEqual([{ keys: [0, 4], params: [0, 4] }]);
    expect(scope.getState(feed.$hasNextPage)).toBe(false);
    expect(scope.getState(feed.$status)).toBe('done');
    expect(scope.getState(feed.$pending)).toBe(false);
  });

  it('starts at the retained head after maxPages eviction and follows a zero cursor on tag invalidation', async () => {
    const { scope, feed, calls, responses, snapshots } = await setup({ maxPages: 2 });
    responses.set(1, 0).set(0, null);
    await allSettled(invalidateTag, { scope, params: 'cursor-feed' });
    expect(calls).toEqual([1, 0]);
    expect(snapshots).toEqual([{ keys: [1, 0], params: [1, 0] }]);
    await allSettled(feed.fetchPrevious, { scope });
    expect(calls).toEqual([1, 0, -9]);
  });

  it('retains the whole original window on a failed fresh cursor and can restart from its head', async () => {
    const { scope, feed, calls, responses, snapshots } = await setup();
    const before = scope.getState(feed.$pages);
    const error = new Error('cursor failed');
    responses.set(0, 77).set(77, error);
    await allSettled(feed.refetchAll, { scope });
    expect(calls).toEqual([0, 77]);
    expect(snapshots).toEqual([]);
    expect(scope.getState(feed.$pages)).toBe(before);
    expect(scope.getState(feed.$pageParams)).toEqual([0, 1, 2]);
    expect(scope.getState(feed.$error)).toBe(error);
    responses.set(0, null);
    await allSettled(feed.refetchAll, { scope });
    expect(calls).toEqual([0, 77, 0]);
    expect(scope.getState(feed.$pageParams)).toEqual([0]);
    expect(scope.getState(feed.$error)).toBeNull();
  });

  it('replays fixed offsets in stored mode and derives the next cursor from the replaced window', async () => {
    const { scope, feed, calls, responses, prefixes } = await setup({ refetchPageParams: 'stored' });
    responses.set(0, null).set(1, 42).set(2, 9);
    await allSettled(invalidateTag, { scope, params: 'cursor-feed' });
    expect(calls).toEqual([0, 1, 2]);
    expect(prefixes).toEqual([{ keys: [0, 1, 2], params: [0, 1, 2] }]);
    expect(scope.getState(feed.$pageParams)).toEqual([0, 1, 2]);
    await allSettled(feed.fetchNext, { scope });
    expect(calls).toEqual([0, 1, 2, 9]);
  });
});
