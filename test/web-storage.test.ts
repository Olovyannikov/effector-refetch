// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import { allSettled, createEffect, createEvent, fork } from 'effector';
import { createQuery, localStorageCache, sessionStorageCache } from '../src';

describe('web storage cache', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('persists and restores entries', () => {
    const cache = localStorageCache();
    cache.set('k', { a: 1 }, 0);
    expect((cache.get('k') as { value: unknown }).value).toEqual({ a: 1 });
  });

  it('invalidates entries on version change (migration)', () => {
    localStorageCache({ version: 1 }).set('k', 'old', 0);

    const v2 = localStorageCache({ version: 2 });
    expect(v2.get('k')).toBeNull(); // stored under v1 -> dropped

    v2.set('k', 'new', 0);
    expect((v2.get('k') as { value: unknown }).value).toBe('new');
  });

  it('drops entries older than maxAge', () => {
    let t = 0;
    const cache = localStorageCache({ maxAge: 100, now: () => t });
    cache.set('k', 1, 0);
    t = 50;
    expect((cache.get('k') as { value: unknown }).value).toBe(1);
    t = 150;
    expect(cache.get('k')).toBeNull();
  });

  it('ignores legacy keys and purges only the named query after a reload', async () => {
    const adapter = localStorageCache();
    adapter.set('1', 'legacy', Date.now());
    adapter.set('user:1', 'legacy', Date.now());
    let calls = 0;
    const effect = createEffect((id: number) => [id, ++calls]);
    const server = fork();
    const first = createQuery({ name: 'user', effect, cache: { adapter } });
    const other = createQuery({ name: 'user:posts', effect, cache: { adapter } });
    await allSettled(first.prefetch, { scope: server, params: 1 });
    await allSettled(other.prefetch, { scope: server, params: 1 });
    expect(calls).toBe(2);

    const purge = createEvent();
    const client = fork();
    const users = createQuery({ name: 'user', effect, cache: { adapter: localStorageCache(), purge } });
    const posts = createQuery({ name: 'user:posts', effect, cache: { adapter: localStorageCache() } });
    await allSettled(purge, { scope: client });
    await allSettled(posts.start, { scope: client, params: 1 });
    expect(client.getState(posts.$data)).toEqual([1, 2]);
    await allSettled(users.start, { scope: client, params: 1 });
    expect(client.getState(users.$data)).toEqual([1, 3]);
    expect(adapter.get('1')).toMatchObject({ value: 'legacy' });
  });

  it('purge clears only prefixed keys', () => {
    localStorage.setItem('other', 'keep');
    const cache = sessionStorageCache();
    cache.set('k', 1, 0);
    cache.purge();
    expect(cache.get('k')).toBeNull();
    expect(localStorage.getItem('other')).toBe('keep');
  });
});
