import { describe, it, expect } from 'vitest';
import { allSettled, createEffect, createEvent, fork, serialize } from 'effector';
import { $queryCache, createQuery, dehydrate, hydrate, inMemoryCache } from '../src';

describe('$queryCache (scope-isolated cache)', () => {
  it('isolates the cache per scope: no cross-scope hits, entries land in own adapters', async () => {
    let calls = 0;
    const fx = createEffect(async (id: number) => {
      calls++;
      return id * 2;
    });
    const query = createQuery({ effect: fx, cache: true, name: 'iso' });

    const cacheA = inMemoryCache();
    const cacheB = inMemoryCache();
    const scopeA = fork({ values: [[$queryCache, cacheA]] });
    const scopeB = fork({ values: [[$queryCache, cacheB]] });

    await allSettled(query.start, { scope: scopeA, params: 1 });
    expect(calls).toBe(1);

    // same params in another scope: its own cache is empty -> fetches again
    await allSettled(query.start, { scope: scopeB, params: 1 });
    expect(calls).toBe(2);

    expect(dehydrate(cacheA)).toHaveLength(1);
    expect(dehydrate(cacheB)).toHaveLength(1);
  });

  it('hits the scope adapter on a repeat start in the same scope', async () => {
    let calls = 0;
    const fx = createEffect(async (id: number) => {
      calls++;
      return id;
    });
    const query = createQuery({ effect: fx, cache: true, name: 'hit' });
    const scope = fork({ values: [[$queryCache, inMemoryCache()]] });

    await allSettled(query.start, { scope, params: 5 });
    await allSettled(query.start, { scope, params: 5 });
    expect(calls).toBe(1);
    expect(scope.getState(query.$data)).toBe(5);
  });

  it('falls back to the per-query adapter when $queryCache is not set', async () => {
    let calls = 0;
    const adapter = inMemoryCache();
    const fx = createEffect(async (id: number) => {
      calls++;
      return id;
    });
    const query = createQuery({ effect: fx, cache: { adapter } });
    const scope = fork();

    await allSettled(query.start, { scope, params: 1 });
    await allSettled(query.start, { scope, params: 1 });
    expect(calls).toBe(1);
    expect(dehydrate(adapter)).toHaveLength(1);
  });

  it('survives a full SSR round-trip: dehydrate on the server, hydrate on the client', async () => {
    let calls = 0;
    const fx = createEffect(async (id: number) => {
      calls++;
      return `todo-${id}`;
    });
    const query = createQuery({ effect: fx, cache: true, name: 'todos' });

    // server
    const serverCache = inMemoryCache();
    const serverScope = fork({ values: [[$queryCache, serverCache]] });
    await allSettled(query.start, { scope: serverScope, params: 7 });
    expect(calls).toBe(1);
    const payload = { cache: dehydrate(serverCache) };

    // client — the documented two-step pattern: fork with serialized values,
    // then point $queryCache at the client adapter (stores are callable)
    const clientCache = inMemoryCache();
    hydrate(clientCache, payload.cache);
    const clientScope = fork();
    await allSettled($queryCache, { scope: clientScope, params: clientCache });
    await allSettled(query.start, { scope: clientScope, params: 7 });
    expect(calls).toBe(1); // served from the hydrated cache
    expect(clientScope.getState(query.$data)).toBe('todo-7');
  });

  it('namespaces keys per query in a shared scope adapter (no collisions)', async () => {
    const userFx = createEffect(async (id: number) => `user-${id}`);
    const postFx = createEffect(async (id: number) => `post-${id}`);
    const userQuery = createQuery({ effect: userFx, cache: true, name: 'user' });
    const postQuery = createQuery({ effect: postFx, cache: true, name: 'post' });

    const cache = inMemoryCache();
    const scope = fork({ values: [[$queryCache, cache]] });

    await allSettled(userQuery.start, { scope, params: 1 });
    await allSettled(postQuery.start, { scope, params: 1 }); // same params, different query

    expect(dehydrate(cache)).toHaveLength(2); // two entries, not one clobbered
    // repeat starts hit their own entries
    expect(scope.getState(userQuery.$data)).toBe('user-1');
    expect(scope.getState(postQuery.$data)).toBe('post-1');
  });

  it('purge clears the scope adapter and leaves other scopes untouched', async () => {
    let calls = 0;
    const purge = createEvent();
    const fx = createEffect(async (id: number) => {
      calls++;
      return id;
    });
    const query = createQuery({ effect: fx, cache: { purge }, name: 'purgeable' });

    const cacheA = inMemoryCache();
    const cacheB = inMemoryCache();
    const scopeA = fork({ values: [[$queryCache, cacheA]] });
    const scopeB = fork({ values: [[$queryCache, cacheB]] });

    await allSettled(query.start, { scope: scopeA, params: 1 });
    await allSettled(query.start, { scope: scopeB, params: 1 });
    expect(calls).toBe(2);

    await allSettled(purge, { scope: scopeA });
    expect(dehydrate(cacheA)).toHaveLength(0);
    expect(dehydrate(cacheB)).toHaveLength(1);

    await allSettled(query.start, { scope: scopeA, params: 1 }); // A purged -> refetch
    expect(calls).toBe(3);
    await allSettled(query.start, { scope: scopeB, params: 1 }); // B untouched -> hit
    expect(calls).toBe(3);
  });

  it('is excluded from serialize(scope)', async () => {
    const fx = createEffect(async (id: number) => id);
    const query = createQuery({ effect: fx, cache: true, name: 'ser' });
    const scope = fork({ values: [[$queryCache, inMemoryCache()]] });
    await allSettled(query.start, { scope, params: 1 });

    const values = serialize(scope);
    const hasAdapter = Object.values(values).some(
      (v) => v != null && typeof v === 'object' && 'get' in (v as object) && 'set' in (v as object),
    );
    expect(hasAdapter).toBe(false);
  });
});

describe('automatic cache ownership', () => {
  it.each(['start', 'prefetch'] as const)(
    'isolates a %s in Alice’s fork from Bob’s request',
    async (action) => {
      const effect = createEffect((id: number) => 'root-' + id);
      const query = createQuery({ effect, cache: true });
      let calls = 0;
      const alice = fork({ handlers: [[effect, () => 'Alice']] });
      const bob = fork({ handlers: [[effect, () => 'Bob-' + ++calls]] });

      await allSettled(query[action], { scope: alice, params: 1 });
      await allSettled(query.start, { scope: bob, params: 1 });
      await allSettled(query.start, { scope: bob, params: 1 });
      expect(bob.getState(query.$data)).toBe('Bob-1');
      expect(calls).toBe(1);
      await allSettled(query.start, { scope: alice, params: 1 });
      expect(alice.getState(query.$data)).toBe('Alice');
    },
  );

  it('only purges the automatic adapter in the calling fork', async () => {
    const purge = createEvent();
    let calls = 0;
    const query = createQuery({ effect: createEffect((id: number) => [id, ++calls]), cache: { purge } });
    const a = fork();
    const b = fork();
    await allSettled(query.start, { scope: b, params: 1 });
    await allSettled(query.start, { scope: a, params: 2 });
    await allSettled(purge, { scope: a });
    await allSettled(query.start, { scope: b, params: 1 });
    expect(b.getState(query.$data)).toEqual([1, 1]);
    await allSettled(query.start, { scope: a, params: 2 });
    expect(a.getState(query.$data)).toEqual([2, 3]);
  });
});

describe('shared cache ownership', () => {
  it.each(['inline', 'scope', 'opaque'] as const)(
    'isolates keys and purges with a shared %s adapter',
    async (kind) => {
      const memory = inMemoryCache();
      const adapter = kind === 'opaque' ? { ...memory, dump: undefined } : memory;
      const cache = kind === 'scope' ? {} : { adapter };
      const scope = kind === 'scope' ? fork({ values: [[$queryCache, adapter]] }) : fork();
      const purge = createEvent();
      let userCalls = 0;
      let postCalls = 0;
      const users = createQuery({
        name: 'user',
        effect: createEffect((id: number) => [id, ++userCalls]),
        cache: { ...cache, purge },
      });
      const posts = createQuery({
        name: 'user:posts',
        effect: createEffect((id: number) => 'post-' + id + '-' + ++postCalls),
        cache,
      });
      await allSettled(users.prefetch, { scope, params: 1 });
      await allSettled(posts.start, { scope, params: 1 });
      expect(scope.getState(posts.$data)).toBe('post-1-1');
      await allSettled(purge, { scope });
      await allSettled(posts.start, { scope, params: 1 });
      expect(postCalls).toBe(1);
      await allSettled(users.start, { scope, params: 1 });
      expect(userCalls).toBe(2);
    },
  );

  it('keeps queries using the same effect separate even with a shared effect sid', async () => {
    const adapter = inMemoryCache();
    let calls = 0;
    const effect = createEffect({ sid: 'same-effect', handler: () => ++calls });
    const first = createQuery({ effect, cache: { adapter } });
    const second = createQuery({ effect, cache: { adapter } });
    const scope = fork();
    await allSettled(first.start, { scope });
    await allSettled(second.start, { scope });
    expect(calls).toBe(2);
  });

  it('shares entries only when the adapter and explicit namespace match', async () => {
    const adapter = inMemoryCache();
    const scope = fork();
    let calls = 0;
    const effect = createEffect((id: number) => id + ++calls);
    const purge = createEvent();
    const first = createQuery({ name: 'one', effect, cache: { adapter, namespace: 'shared', purge } });
    const second = createQuery({ name: 'two', effect, cache: { adapter, namespace: 'shared' } });
    const other = createQuery({ name: 'shared', effect, cache: { adapter } });
    await allSettled(first.start, { scope, params: 1 });
    await allSettled(second.start, { scope, params: 1 });
    expect(scope.getState(second.$data)).toBe(2);
    await allSettled(other.start, { scope, params: 1 });
    expect(scope.getState(other.$data)).toBe(3);
    await allSettled(purge, { scope });
    await allSettled(second.start, { scope, params: 1 });
    expect(scope.getState(second.$data)).toBe(4);
    await allSettled(other.start, { scope, params: 1 });
    expect(scope.getState(other.$data)).toBe(3);
  });
});

it('purges hydrated keys before the first read even if the target has no dump', async () => {
  const purge = createEvent();
  const source = inMemoryCache();
  const query = createQuery({ name: 'opaque', effect: createEffect((id: number) => id), cache: { purge } });
  await allSettled(query.prefetch, { scope: fork({ values: [[$queryCache, source]] }), params: 7 });
  const target = inMemoryCache();
  const opaque = { ...target, dump: undefined };
  hydrate(opaque, dehydrate(source));
  expect(dehydrate(target)).toHaveLength(1);
  await allSettled(purge, { scope: fork({ values: [[$queryCache, opaque]] }) });
  expect(dehydrate(target)).toHaveLength(0);
});
