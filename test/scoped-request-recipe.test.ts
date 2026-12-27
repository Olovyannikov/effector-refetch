import { allSettled, fork } from 'effector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProtectedRequestFx } from '../examples/scoped-request';
import { createBarrier } from '../src';

describe('auth barrier HTTP recipe', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('locks only the fork that received the 401 after fetch', async () => {
    const barrier = createBarrier();
    const request = createProtectedRequestFx(barrier);
    const a = fork();
    const b = fork();
    vi.stubGlobal('fetch', async (url: string) =>
      url === '/a' ? new Response(null, { status: 401 }) : Response.json({ id: 2 }),
    );

    const [expired, valid] = await Promise.all([
      allSettled(request, { scope: a, params: '/a' }),
      allSettled(request, { scope: b, params: '/b' }),
    ]);

    expect(expired).toMatchObject({ status: 'fail', value: { status: 401 } });
    expect(valid).toEqual({ status: 'done', value: { id: 2 } });
    expect(a.getState(barrier.$locked)).toBe(true);
    expect(b.getState(barrier.$locked)).toBe(false);
    expect(barrier.$locked.getState()).toBe(false);
  });
});
