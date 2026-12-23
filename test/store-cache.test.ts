import {
  allSettled,
  createEffect,
  createEvent,
  createStore,
  createWatch,
  fork,
  serialize,
  type Scope,
} from 'effector';
import { describe, expect, it, vi } from 'vitest';
import { configOf } from '../src/engine/config';
import {
  $queryCache,
  cache,
  createContract,
  createQuery,
  dehydrate,
  inMemoryCache,
  invalidateTag,
} from '../src';

const wire = (scope: Scope) => JSON.parse(JSON.stringify(serialize(scope)));

describe('automatic cache transfer', () => {
  it('keeps off-screen entries out of the default payload', async () => {
    const q = createQuery({ name: 'private', handler: (id: number) => 'private-' + id, cache: true });
    const server = fork();
    await allSettled(q.prefetch, { scope: server, params: 1 });
    expect(wire(server)).toEqual({});
    await allSettled(q.start, { scope: server, params: 2 });
    expect(JSON.stringify(wire(server))).not.toContain('private-1');
  });

  it('updates the private store on writes and purge, keeping previous snapshots stable on hits', async () => {
    const purge = createEvent();
    const q = createQuery({ handler: (id: number) => id, cache: { purge } });
    const { $entries } = configOf(q).cache!.local!;
    const scope = fork();
    const changes = vi.fn();
    createWatch({ unit: $entries.updates, scope, fn: changes });
    await allSettled(q.prefetch, { scope, params: 1 });
    const snapshot = scope.getState($entries);
    expect(snapshot.size).toBe(1);
    await allSettled(q.start, { scope, params: 1 });
    await allSettled(q.prefetch, { scope, params: 1 });
    expect(scope.getState($entries)).toBe(snapshot);
    expect(changes).toHaveBeenCalledTimes(1);
    await allSettled(q.start, { scope, params: 2 });
    expect(scope.getState($entries).size).toBe(2);
    await allSettled(purge, { scope });
    expect(scope.getState($entries).size).toBe(0);
    expect(snapshot.size).toBe(1);
    expect(changes).toHaveBeenCalledTimes(3);
  });

  it('keeps global entries out of forks created after a global write', async () => {
    const handler = vi.fn((id: number) => id);
    const q = createQuery({ name: 'late-fork', handler, cache: { serialize: true } });
    await q.startAsync(1);
    await allSettled(q.start, { scope: fork(), params: 1 });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('ignores a transferred cache when the client opted out', async () => {
    const handler = vi.fn((id: number) => id);
    const server = fork();
    const producer = createQuery({ name: 'public', handler, cache: { serialize: true } });
    await allSettled(producer.prefetch, { scope: server, params: 3 });
    const client = fork({ values: wire(server) });
    const consumer = createQuery({ name: 'public', handler, cache: true });
    await allSettled(consumer.start, { scope: client, params: 3 });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('transfers multiple raw entries and prefetches across separate models with the same name', async () => {
    const handler = vi.fn((id: number) => ({ id, name: 'user-' + id }));
    function model(prefix: string) {
      const effect = createEffect((id: number) => handler(id));
      return createQuery({
        name: 'profiles',
        effect,
        mapParams: (key: string) => +key,
        mapData: ({ result }) => prefix + result.name,
        cache: { serialize: true, key: (id) => String(id) },
      });
    }
    const a = model('server-');
    const server = fork();
    await allSettled(a.start, { scope: server, params: '01' });
    await allSettled(a.prefetch, { scope: server, params: '2' });
    await allSettled(a.refresh, { scope: server, params: '3' });
    const values = wire(server);
    expect(values['er/profiles/$cache']).toHaveLength(3);
    const b = model('client-');
    const client = fork({ values });
    for (const id of ['1', '2', '3']) {
      await allSettled(b.start, { scope: client, params: id });
      expect(client.getState(b.$data)).toBe('client-user-' + id);
      expect(client.getState(b.$dataParams)).toBe(id);
    }
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it('supports the standalone operator, custom keys and a prefetch-only payload', async () => {
    const handler = vi.fn((key: string) => key);
    const q = cache(createQuery({ name: 'lookup', handler }), { serialize: true, key: (key) => key });
    const scope = fork();
    for (const params of ['__proto__', '', 'constructor']) await allSettled(q.prefetch, { scope, params });
    const values = wire(scope);
    expect(Object.keys(values)).toEqual(['er/lookup/$cache']);
    const client = fork({ values });
    for (const params of ['__proto__', '', 'constructor']) {
      await allSettled(q.start, { scope: client, params });
      expect(client.getState(q.$data)).toBe(params);
    }
    expect(handler).toHaveBeenCalledTimes(3);
    expect(wire(client)['er/lookup/$cache']).toEqual(values['er/lookup/$cache']);
    const again = fork({ values: serialize(client) });
    await allSettled(q.start, { scope: again, params: '__proto__' });
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it('uses the post-mapping identity and keeps purge and future writes local to a fork', async () => {
    const purge = createEvent();
    const $account = createStore('alice');
    const handler = vi.fn((key: string) => key);
    const q = createQuery({
      name: 'byAccount',
      effect: createEffect(handler),
      source: $account,
      mapParams: (id: number, user) => user + id,
      cache: { serialize: true, purge },
    });
    const server = fork();
    await allSettled(q.prefetch, { scope: server, params: 1 });
    const values = wire(server);
    const alice = fork({ values });
    const bob = fork({ values });
    await allSettled($account, { scope: bob, params: 'bob' });
    await allSettled(q.start, { scope: bob, params: 1 });
    expect(bob.getState(q.$data)).toBe('bob1');
    await allSettled(purge, { scope: bob });
    await allSettled(q.start, { scope: alice, params: 1 });
    expect(alice.getState(q.$data)).toBe('alice1');
    expect(handler.mock.calls).toEqual([['alice1'], ['bob1']]);
    await allSettled(q.start, { scope: bob, params: 1 });
    expect(handler).toHaveBeenCalledTimes(3);
    expect(values['er/byAccount/$cache']).toHaveLength(1);
  });

  it('preserves storedAt and revalidates stale snapshots with SWR', async () => {
    let calls = 0;
    const q = createQuery({
      name: 'stale',
      handler: () => ++calls,
      cache: { serialize: true, staleAfter: 100, swr: true },
    });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      const server = fork();
      await allSettled(q.prefetch, { scope: server, params: undefined });
      clock.mockReturnValue(1101);
      const client = fork({ values: wire(server) });
      const seen: unknown[] = [];
      createWatch({ unit: q.$data.updates, scope: client, fn: (value) => seen.push(value) });
      await allSettled(q.start, { scope: client, params: undefined });
      expect(seen).toEqual([1, 2]);
      expect(client.getState(q.$stale)).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  it('validates restored results before a hit or stale serve and ignores malformed records', async () => {
    const check = vi.fn(({ result }: { result: number }) => typeof result === 'number');
    const handler = vi.fn((id: number) => id);
    const q = createQuery({
      name: 'checked',
      handler,
      contract: createContract<number>({ isData: (raw) => raw !== -1 }),
      validate: check,
      cache: { serialize: true, swr: true, staleAfter: 30_000 },
    });
    const server = fork();
    await allSettled(q.prefetch, { scope: server, params: 1 });
    const values = wire(server);
    const key = 'er/checked/$cache';
    const [entry] = values[key];
    for (const payload of [
      [null, { ...entry, value: 'bad', restored: false }],
      [{ ...entry, value: -1, storedAt: 0 }],
      [{ ...entry, value: 42, storedAt: 'invalid' }],
      [{ key: entry.key, storedAt: entry.storedAt }],
      { bogus: true },
    ]) {
      const client = fork({ values: { [key]: payload } });
      const seen: unknown[] = [];
      createWatch({ unit: q.$data.updates, scope: client, fn: (value) => seen.push(value) });
      await allSettled(q.start, { scope: client, params: 1 });
      expect(seen).toEqual([1]);
    }
    expect(check).toHaveBeenCalledWith({ result: 'bad', params: 1 });
    expect(handler).toHaveBeenCalledTimes(6);
  });

  it('purges restored prefetches by tag before the first read', async () => {
    const handler = vi.fn((id: number) => id);
    const q = createQuery({ name: 'tagged', tags: ['private-tag'], handler, cache: { serialize: true } });
    const server = fork();
    await allSettled(q.prefetch, { scope: server, params: 1 });
    const client = fork({ values: wire(server) });
    await allSettled(invalidateTag, { scope: client, params: 'private-tag' });
    await allSettled(q.start, { scope: client, params: 1 });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('leaves scope overrides on the adapter transfer path', async () => {
    const adapter = inMemoryCache();
    const q = createQuery({ name: 'override', handler: (id: number) => id, cache: { serialize: true } });
    const scope = fork({ values: [[$queryCache, adapter]] });
    await allSettled(q.prefetch, { scope, params: 2 });
    expect(dehydrate(adapter)).toHaveLength(1);
    expect(wire(scope)).toEqual({});
  });

  it('requires a stable query name and rejects simultaneous explicit adapters', () => {
    const handler = () => 1;
    expect(() => createQuery({ handler, cache: { serialize: true } })).toThrow(/name/);
    expect(() =>
      cache(createQuery({ name: 'conflict', handler }), { serialize: true, adapter: inMemoryCache() }),
    ).toThrow(/adapter/);
  });
});
