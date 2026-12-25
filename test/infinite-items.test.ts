import { allSettled, createEvent, createWatch, fork, scopeBind, serialize } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import { createInfiniteQuery, createMutation, optimisticUpdate, update } from '../src';
import { deferredEffect } from './support/harness';

type Item = { id: number; label: string };
type Page = { items: readonly Item[] };

function page(prefix: string, offset: number): Page {
  const item = (id: number) => ({ id, label: prefix + offset + ':' + id });
  return { items: [item(offset), item(offset + 1), { id: offset, label: 'duplicate' }] };
}

function setup(options: { maxPages?: number; accumulate?: boolean } = {}) {
  const handler = vi.fn(({ params, pageParam }: { params: string; pageParam: number }) =>
    page(params, pageParam),
  );
  const feed = createInfiniteQuery<string, number, Page>({
    name: 'projected',
    handler,
    initialPageParam: 0,
    getNextPageParam: ({ lastPageParam }) => lastPageParam + 1,
    getPreviousPageParam: ({ firstPageParam }) => firstPageParam - 1,
    cache: { maxEntries: 2 },
    ...options,
  });
  const $items = feed.selectItems((p) => p.items, { dedupeBy: (item) => item.id });
  const scope = fork();
  const labels = () => scope.getState($items).map((i) => i.label);
  return {
    feed,
    scope,
    $items,
    labels,
    handler,
    start: scopeBind(feed.startAsync, { scope }),
    next: scopeBind(feed.fetchNextAsync, { scope }),
    previous: scopeBind(feed.fetchPreviousAsync, { scope }),
  };
}

describe('infinite item projections', () => {
  it('keeps duplicates by default and creates independent views without editing pages or async results', async () => {
    const { feed, scope, labels, start, next } = setup();
    const $all = feed.selectItems((p) => p.items);
    const $ids = feed.selectItems((p) => p.items.map((i) => i.id));
    expect(labels()).toEqual([]);
    await start('A');
    const pages = await next();
    expect(pages).toEqual([page('A', 0), page('A', 1)]);
    expect(scope.getState(feed.$pages)).toBe(pages);
    expect(scope.getState(feed.$pageParams)).toEqual([0, 1]);
    expect(scope.getState($all)).toEqual(pages!.flatMap((p) => p.items));
    expect(scope.getState($ids)).toEqual([0, 1, 0, 1, 2, 1]);
    expect(labels()).toEqual(['A0:0', 'A0:1', 'A1:2']);
  });

  it('uses current page order for prepends and promotes the next copy after eviction', async () => {
    const { labels, start, next, previous } = setup({ maxPages: 2 });
    await start('A');
    await previous();
    expect(labels()).toEqual(['A-1:-1', 'A-1:0', 'A0:1']);
    await next();
    expect(labels()).toEqual(['A0:0', 'A0:1', 'A1:2']);
    await next();
    expect(labels()).toEqual(['A1:1', 'A1:2', 'A2:3']);
  });

  it('keeps different key types distinct, including falsy keys and prototype names', async () => {
    const feed = createInfiniteQuery<void, number, readonly (string | number)[]>({
      initialPageParam: 0,
      handler: () => [0, '0', '', '__proto__', 0, '', '__proto__'],
      getNextPageParam: () => null,
    });
    const $items = feed.selectItems((p) => p, { dedupeBy: (item) => item });
    const scope = fork();
    await allSettled(feed.start, { scope });
    expect(scope.getState($items)).toEqual([0, '0', '', '__proto__']);
  });

  it('derives only the retained page in stream mode and clears on reset', async () => {
    const { feed, scope, start, next, labels } = setup({ accumulate: false });
    await start('A');
    await next();
    expect(labels()).toEqual(['A1:1', 'A1:2']);
    await allSettled(feed.reset, { scope });
    expect(labels()).toEqual([]);
  });

  it('restores a cached projection and rebuilds it on hydration without serializing a second list', async () => {
    const { scope, start, next, labels, handler, $items } = setup();
    await start('A');
    await next();
    await start('B');
    expect(labels()).toEqual(['B0:0', 'B0:1']);
    await start('A');
    expect(handler).toHaveBeenCalledTimes(3);
    expect(labels()).toEqual(['A0:0', 'A0:1', 'A1:2']);
    const wire = JSON.stringify(serialize(scope));
    expect(wire.match(/A0:0/g)).toHaveLength(1);
    expect(wire).not.toContain('B0:0');
    const client = fork({ values: JSON.parse(wire) });
    expect(client.getState($items)).toEqual(scope.getState($items));
    expect(fork().getState($items)).toEqual([]);
  });

  it('shows only committed reloads and preserves the previous list when cancelled', async () => {
    const calls = deferredEffect<{ params: string; pageParam: number }, Page>();
    const feed = createInfiniteQuery({
      effect: calls.fx,
      initialPageParam: 0,
      getNextPageParam: ({ lastPageParam }) => lastPageParam + 1,
    });
    const $items = feed.selectItems((p) => p.items, { dedupeBy: (i) => i.id });
    const scope = fork();
    const start = scopeBind(feed.startAsync, { scope })('A');
    calls.resolve(0, page('A', 0));
    await start;
    const next = scopeBind(feed.fetchNextAsync, { scope })();
    calls.resolve(1, page('A', 1));
    await next;
    const seen = vi.fn();
    createWatch({ unit: $items, scope, fn: seen });
    const reload = scopeBind(feed.refetchAllAsync, { scope });
    const cancelled = reload().catch((e) => e);
    scopeBind(feed.cancel, { scope })();
    expect(await cancelled).toMatchObject({ reason: 'cancelled' });
    calls.resolve(2, page('stale', 0));
    await allSettled(scope);
    const refresh = reload();
    calls.resolve(3, page('new', 0));
    await vi.waitFor(() => expect(calls.started).toHaveLength(5));
    expect(seen).not.toHaveBeenCalled();
    calls.resolve(4, page('new', 1));
    await refresh;
    expect(seen).toHaveBeenCalledTimes(1);
    expect(scope.getState($items).map((i) => i.label)).toEqual(['new0:0', 'new0:1', 'new1:2']);
  });

  it('follows optimistic edits, rollback and confirmed changes', async () => {
    const { feed, scope, start, labels } = setup();
    const save = deferredEffect<string, string>();
    const mutation = createMutation({ effect: save.fx });
    optimisticUpdate({ query: feed, on: mutation, update: () => [page('draft', 0)] });
    const edit = createEvent();
    update({ query: feed, on: edit, fn: () => [page('saved', 0)] });
    await start('A');
    scopeBind(mutation.start, { scope })('save');
    expect(labels()).toEqual(['draft0:0', 'draft0:1']);
    save.reject(0);
    await allSettled(scope);
    expect(labels()).toEqual(['A0:0', 'A0:1']);
    await allSettled(edit, { scope });
    expect(labels()).toEqual(['saved0:0', 'saved0:1']);
  });
});
