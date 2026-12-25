import { allSettled, createEffect, fork, serialize, type Scope } from 'effector';
import { describe, expect, it, vi } from 'vitest';

const wire = (scope: Scope) => JSON.parse(JSON.stringify(serialize(scope)));

// Load a fresh copy of the library, including the module-level counters.
async function bundle() {
  vi.resetModules();
  return import('../src');
}
type Library = typeof import('../src');

function feed(lib: Library, name?: string) {
  return lib.createInfiniteQuery({
    name,
    debug: true,
    initialPageParam: 0,
    handler: ({ params, pageParam }: { params: string; pageParam: number }) => params + pageParam,
    getNextPageParam: ({ lastPageParam }) => lastPageParam + 1,
  });
}

describe('SSR operation identity', () => {
  it('does not swap anonymous data and errors when another bundle creates queries in reverse order', async () => {
    const first = (lib: Library) => lib.createQuery({ handler: (s: string) => s + ' result', debug: true });
    const second = (lib: Library) =>
      lib.createQuery({
        handler: (_s: string): string => {
          throw Error('offline');
        },
      });
    const server = await bundle();
    const a = first(server);
    const b = second(server);
    const scope = fork({ values: [[server.$queryServer, true]] });
    await allSettled(a.start, { scope, params: 'one' });
    await allSettled(b.start, { scope, params: 'two' });
    const values = wire(scope);
    const local = fork({ values });
    expect(local.getState(a.$data)).toBe('one result');
    expect(local.getState(b.$error)).toMatchObject({ message: 'offline' });
    const client = await bundle();
    const otherB = second(client);
    const otherA = first(client);
    const restored = fork({ values });
    for (const q of [otherA, otherB]) {
      expect(restored.getState(q.$status)).toBe('initial');
      expect(restored.getState(q.$params)).toBeNull();
      expect(restored.getState(q.$data)).toBeNull();
      expect(restored.getState(q.$error)).toBeNull();
    }
  });

  it('isolates anonymous mutations and page windows while preserving same-definition forks', async () => {
    const server = await bundle();
    const mutation = server.createMutation({ handler: (n: number) => n + 1 });
    const list = feed(server);
    const scope = fork();
    await allSettled(mutation.start, { scope, params: 3 });
    await allSettled(list.start, { scope, params: 'A' });
    await allSettled(list.fetchNext, { scope });
    const values = wire(scope);
    const local = fork({ values });
    expect(local.getState(mutation.$data)).toBe(4);
    expect(local.getState(list.$pages)).toEqual(['A0', 'A1']);
    const client = await bundle();
    const other = client.createMutation({ handler: (n: number) => n - 1 });
    const otherFeed = feed(client);
    const restored = fork({ values });
    expect(restored.getState(other.$data)).toBeNull();
    expect(restored.getState(other.$params)).toBeNull();
    expect(restored.getState(otherFeed.$pages)).toEqual([]);
    expect(restored.getState(otherFeed.$params)).toBeNull();
  });

  it('does not hydrate another operation sharing the same effect SID', async () => {
    const lib = await bundle();
    const effect = createEffect({ sid: 'lookup', handler: (n: number) => n });
    const one = lib.createQuery({ effect, mapData: ({ result }) => String(result) });
    const two = lib.createQuery({ effect, mapData: ({ result }) => result * 2 });
    const write = lib.createMutation({ effect });
    const named = lib.createQuery({ name: 'lookup', effect });
    const scope = fork();
    await allSettled(one.start, { scope, params: 1 });
    const restored = fork({ values: wire(scope) });
    expect(restored.getState(one.$data)).toBe('1');
    expect(restored.getState(two.$data)).toBeNull();
    expect(restored.getState(write.$data)).toBeNull();
    expect(restored.getState(named.$data)).toBeNull();
    await allSettled(two.start, { scope, params: 3 });
    await allSettled(write.start, { scope, params: 9 });
    const all = fork({ values: wire(scope) });
    expect(all.getState(one.$data)).toBe('1');
    expect(all.getState(two.$data)).toBe(6);
    expect(all.getState(write.$data)).toBe(9);
  });

  it('does not let generated IDs occupy the namespace of explicit names', async () => {
    const lib = await bundle();
    const anonymous = lib.createQuery({ handler: () => 1 });
    const anonymousFeed = feed(lib);
    const named = lib.createQuery({ name: 'q1', handler: () => 2 });
    const namedFeed = feed(lib, 'inf1');
    const scope = fork();
    await allSettled(anonymous.start, { scope, params: undefined });
    await allSettled(anonymousFeed.start, { scope, params: 'A' });
    const client = fork({ values: wire(scope) });
    expect(client.getState(named.$data)).toBeNull();
    expect(client.getState(namedFeed.$pages)).toEqual([]);
  });

  it('ignores legacy anonymous counter and effect keys unless the operation explicitly claims a name', async () => {
    const lib = await bundle();
    const anonymous = lib.createQuery({ handler: () => 0 });
    const effect = createEffect({ sid: 'lookup', handler: () => 0 });
    const viaEffect = lib.createQuery({ effect });
    const explicit = lib.createQuery({ effect, name: 'lookup' });
    const restored = fork({
      values: {
        'er/q1/$data': 1,
        'er/lookup/$data': 2,
      },
    });
    expect(restored.getState(anonymous.$data)).toBeNull();
    expect(restored.getState(viaEffect.$data)).toBeNull();
    expect(restored.getState(explicit.$data)).toBe(2);
  });

  it('keeps named operations and opted-in caches portable across reversed bundle order', async () => {
    const load = vi.fn((key: string) => key + ' data');
    const query = (lib: Library) =>
      lib.createQuery({ name: 'profile', handler: load, cache: { serialize: true } });
    const mutation = (lib: Library) =>
      lib.createMutation({ name: 'save', handler: (key: string) => key + ' saved' });
    const server = await bundle();
    const q = query(server);
    const m = mutation(server);
    const list = feed(server, 'inbox');
    const scope = fork();
    await allSettled(q.start, { scope, params: 'A' });
    await allSettled(m.start, { scope, params: 'B' });
    await allSettled(list.start, { scope, params: 'C' });
    const values = wire(scope);
    expect(values['er/profile/$data']).toBe('A data');
    expect(values['er/save/$data']).toBe('B saved');
    expect(values['er/inbox/$infinite'].pages).toEqual(['C0']);
    expect(Object.keys(values).every((key) => /^er\/(profile|save|inbox)\//.test(key))).toBe(true);
    const client = await bundle();
    const newList = feed(client, 'inbox');
    const newM = mutation(client);
    const newQ = query(client);
    const restored = fork({ values });
    expect(restored.getState(newList.$pages)).toEqual(['C0']);
    expect(restored.getState(newM.$data)).toBe('B saved');
    expect(restored.getState(newQ.$data)).toBe('A data');
    await allSettled(newQ.start, { scope: restored, params: 'A' });
    expect(load).toHaveBeenCalledTimes(1);
  });
});
