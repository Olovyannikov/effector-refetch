import { allSettled, fork, scopeBind, serialize, type Scope } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import { $queryServer, createInfiniteQuery, isHttpError, RequestError } from '../src';

const wire = (scope: Scope) => JSON.parse(JSON.stringify(serialize(scope)));
const restore = (scope: Scope) => fork({ values: wire(scope) });
const server = () => fork({ values: [[$queryServer, true]] });

function setup(name: string) {
  const failures = new Map<number, Error>();
  const handler = vi.fn(({ pageParam }: { params: string; pageParam: number }) => {
    if (failures.has(pageParam)) throw failures.get(pageParam);
    return pageParam;
  });
  const feed = createInfiniteQuery<string, number, number, Error>({
    name,
    handler,
    initialPageParam: 0,
    getNextPageParam: ({ lastPageParam }) => lastPageParam + 1,
    getPreviousPageParam: ({ firstPageParam }) => firstPageParam - 1,
  });
  return { feed, failures, handler };
}

describe('infinite query error hydration', () => {
  it('keeps a failed next page after a successful prepend clears the aggregate error', async () => {
    const { feed, failures } = setup('edges');
    const scope = server();
    await allSettled(feed.start, { scope, params: 'A' });
    const data: { secret: string; self?: unknown } = { secret: 'private body' };
    data.self = data;
    failures.set(1, new RequestError('missing', { status: 404, data, cause: Error('private cause') }));
    await allSettled(feed.fetchNext, { scope });
    await allSettled(feed.fetchPrevious, { scope });
    const values = wire(scope);
    const client = fork({ values });
    expect(client.getState(feed.$pages)).toEqual([-1, 0]);
    expect(client.getState(feed.$status)).toBe('done');
    expect(client.getState(feed.$error)).toBeNull();
    expect(isHttpError(client.getState(feed.$nextPageError), 404)).toBe(true);
    expect(values['er/edges/$nextPageError']).toEqual({
      name: 'RequestError',
      message: 'missing',
      status: 404,
    });
    expect(JSON.stringify(values)).not.toContain('private');
    expect(fork().getState(feed.$nextPageError)).toBeNull();
    failures.clear();
    await allSettled(feed.fetchNext, { scope: client });
    expect(client.getState(feed.$pages)).toEqual([-1, 0, 1]);
    expect(restore(client).getState(feed.$nextPageError)).toBeNull();
    expect(scope.getState(feed.$nextPageError)?.message).toBe('missing');
  });

  it('restores named feeds created in reverse order without running the client handlers', async () => {
    const a = setup('first');
    const b = setup('second');
    const scope = server();
    a.failures.set(0, Object.assign(new Error('first load'), { code: 'INITIAL', token: 'hidden' }));
    b.failures.set(-1, new Error('older'));
    await allSettled(a.feed.start, { scope, params: 'A' });
    await allSettled(b.feed.start, { scope, params: 'B' });
    await allSettled(b.feed.fetchPrevious, { scope });
    const values = wire(scope);
    const second = setup('second');
    const first = setup('first');
    const client = fork({ values });
    expect(client.getState(first.feed.$initialError)).toMatchObject({
      message: 'first load',
      code: 'INITIAL',
    });
    expect(client.getState(second.feed.$previousPageError)).toMatchObject({ message: 'older' });
    expect(client.getState(first.feed.$previousPageError)).toBeNull();
    expect(client.getState(second.feed.$initialError)).toBeNull();
    expect(JSON.stringify(values)).not.toContain('hidden');
    expect(first.handler).not.toHaveBeenCalled();
    expect(second.handler).not.toHaveBeenCalled();
  });

  it('retains both directions across a reload failure and clears them on selection or reset', async () => {
    const { feed, failures } = setup('both');
    const scope = server();
    await allSettled(feed.start, { scope, params: 'A' });
    failures.set(1, new Error('next'));
    failures.set(-1, new Error('previous'));
    failures.set(0, new Error('reload'));
    await allSettled(feed.fetchNext, { scope });
    await allSettled(feed.fetchPrevious, { scope });
    await allSettled(feed.refetchAll, { scope });
    const client = restore(scope);
    expect(client.getState(feed.$error)?.message).toBe('reload');
    expect(client.getState(feed.$nextPageError)?.message).toBe('next');
    expect(client.getState(feed.$previousPageError)?.message).toBe('previous');
    expect(client.getState(feed.$initialError)).toBeNull();
    failures.clear();
    await allSettled(feed.start, { scope: client, params: 'B' });
    await allSettled(feed.reset, { scope });
    for (const fresh of [restore(client), restore(scope)]) {
      expect(fresh.getState(feed.$previousPageError)).toBeNull();
      expect(fresh.getState(feed.$nextPageError)).toBeNull();
    }
  });

  it('serializes the settled error while retrying, excluding intermediate attempts and timers', async () => {
    vi.useFakeTimers();
    try {
      let message = 'settled';
      const feed = createInfiniteQuery<void, number, number, Error, string>({
        name: 'retry-edge',
        initialPageParam: 0,
        getNextPageParam: () => 1,
        handler: ({ pageParam }) => {
          if (pageParam) throw new Error(message);
          return 0;
        },
        mapError: ({ error }) => error.message,
        retry: { times: 1, delay: 100, suppressIntermediateErrors: false },
      });
      const scope = server();
      await allSettled(feed.start, { scope });
      const first = allSettled(feed.fetchNext, { scope });
      await vi.advanceTimersByTimeAsync(100);
      await first;
      message = 'intermediate';
      const retry = allSettled(feed.fetchNext, { scope });
      await vi.advanceTimersByTimeAsync(0);
      expect(scope.getState(feed.$nextPageError)).toBeNull();
      expect(scope.getState(feed.$error)).toBe('intermediate');
      const values = wire(scope);
      expect(JSON.stringify(values)).not.toContain('intermediate');
      const client = fork({ values });
      expect(client.getState(feed.$nextPageError)).toBe('settled');
      expect(client.getState(feed.$isFetchingNextPage)).toBe(false);
      scopeBind(feed.cancel, { scope })();
      await retry;
      expect(restore(scope).getState(feed.$nextPageError)).toBe('settled');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
