import { allSettled, fork, scopeBind } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import { createOffsetFeed } from '../examples/offset-feed';

function setup() {
  const rows = Array.from({ length: 7 }, (_, i) => ({ id: 'i' + i }));
  const load = vi.fn(async (offset: number, limit: number) => ({
    items: rows.slice(offset, offset + limit),
    total: rows.length,
  }));
  const { feed, insert, remove, $items } = createOffsetFeed(load);
  const scope = fork();
  return {
    feed,
    rows,
    scope,
    requests: () => load.mock.calls,
    ids: () => scope.getState($items).map((item) => item.id),
    insert: () => allSettled(insert, { scope, params: { id: 'draft' } }),
    remove: () => allSettled(remove, { scope, params: 'i0' }),
    start: scopeBind(feed.startAsync, { scope }),
    next: scopeBind(feed.fetchNextAsync, { scope }),
    refresh: scopeBind(feed.refetchAllAsync, { scope }),
  };
}

describe('offset pagination recipe', () => {
  it.each(['insert', 'remove'] as const)('keeps offset 4 after a local %s', async (edit) => {
    const model = setup();
    const { feed, scope, start, next, ids, requests } = model;
    await start();
    await next();
    await model[edit]();
    await next();
    expect(requests()).toEqual([
      [0, 2],
      [2, 2],
      [4, 2],
    ]);
    expect(scope.getState(feed.$pageParams)).toEqual([0, 2, 4]);
    expect(ids()).toEqual([...(edit === 'insert' ? ['draft', 'i0'] : []), 'i1', 'i2', 'i3', 'i4', 'i5']);
    await next();
    expect(ids().slice(-1)).toEqual(['i6']);
    expect(scope.getState(feed.$hasNextPage)).toBe(false);
    expect(await next()).toBeNull();
    expect(requests()).toHaveLength(4);

    await model.refresh();
    expect(ids()).toEqual(model.rows.map((item) => item.id));
  });

  it('ignores edits before loading and keeps the total on an edited first page', async () => {
    const { insert, remove, start, next, feed, scope, ids } = setup();
    await insert();
    await remove();
    expect(scope.getState(feed.$pages)).toEqual([]);
    await start();
    await insert();
    await remove();
    expect(scope.getState(feed.$pages)[0].total).toBe(7);
    await next();
    expect(ids()).toEqual(['draft', 'i1', 'i2', 'i3']);
  });

  it('deduplicates a server overlap only in the view and refreshes the retained window', async () => {
    const { rows, start, next, refresh, scope, feed, ids, requests } = setup();
    await start();
    rows.unshift({ id: 'new' });
    await next();
    expect(ids()).toEqual(['i0', 'i1', 'i2']);
    expect(scope.getState(feed.$pages)[1].items[0].id).toBe('i1');
    await next();
    expect(requests()[2]).toEqual([4, 2]);
    await refresh();
    expect(ids()).toEqual(['new', 'i0', 'i1', 'i2', 'i3', 'i4']);
    expect(requests().slice(3)).toEqual([
      [0, 2],
      [2, 2],
      [4, 2],
    ]);
  });

  it('recovers a skipped item after a server deletion by restarting from zero', async () => {
    const { rows, start, next, scope, feed, ids } = setup();
    await start();
    rows.shift();
    await next();
    expect(ids()).toEqual(['i0', 'i1', 'i3', 'i4']);
    await start();
    expect(ids()).toEqual(['i1', 'i2']);
    expect(scope.getState(feed.$pageParams)).toEqual([0]);
  });
});
