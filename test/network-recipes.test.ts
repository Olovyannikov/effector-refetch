import { fork, scopeBind } from 'effector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCountryQuery } from '../examples/country-query';
import { graphql } from '../examples/graphql-client';
import { createPokedex } from '../examples/pokedex';
import { createQuery } from '../src';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GraphQL recipe', () => {
  const document = 'query Country($code: ID!) { country(code: $code) { name } }';
  const variables = { code: 'BR' };
  const makeQuery = () =>
    createQuery({
      effect: graphql<{ country: { name: string } | null }, typeof variables>('/graphql', document),
      cache: true,
    });

  it('sends the document, variables and abort signal and accepts a nullable field', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ data: { country: null } }),
    );
    vi.stubGlobal('fetch', fetch);
    const start = scopeBind(makeQuery().startAsync, { scope: fork() });
    expect(await start(variables)).toEqual({ country: null });
    await start(variables);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('/graphql');
    expect(init.method).toBe('POST');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({ query: document, variables });
  });

  it('aborts the previous fetch when the demo switches countries', async () => {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
    const firstStarted = new Promise<void>((resolve) => {
      fetch.mockImplementationOnce(
        (_url, init) =>
          new Promise<Response>((_, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
            resolve();
          }),
      );
    });
    fetch.mockResolvedValueOnce(Response.json({ data: { country: { name: 'Germany' } } }));
    vi.stubGlobal('fetch', fetch);
    const start = scopeBind(createCountryQuery().startAsync, { scope: fork() });
    const first = start(variables);
    await firstStarted;
    const second = start({ code: 'DE' });
    await expect(first).rejects.toMatchObject({ reason: 'superseded' });
    expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
    await expect(second).resolves.toEqual({ name: 'Germany' });
  });

  it('rejects partial data with GraphQL errors and leaves the cache empty', async () => {
    const errors = [{ message: 'Access denied' }];
    vi.stubGlobal('fetch', async () => Response.json({ data: { country: null }, errors }));
    const query = makeQuery();
    const scope = fork();
    await expect(scopeBind(query.startAsync, { scope })(variables)).rejects.toMatchObject({
      kind: 'request',
      message: 'Access denied',
      data: errors,
    });
    expect(scope.getState(query.$error)?.status).toBeUndefined();
    expect(await scopeBind(query.cache.read, { scope })(variables)).toBeNull();
  });

  it.each([
    Response.json({ data: { country: null } }, { status: 503 }),
    new Response('Unavailable', { status: 503 }),
  ])('preserves a non-2xx status even with a misleading or non-JSON body (%#)', async (response) => {
    vi.stubGlobal('fetch', async () => response);
    await expect(scopeBind(makeQuery().startAsync, { scope: fork() })(variables)).rejects.toMatchObject({
      kind: 'http',
      status: 503,
    });
  });

  it.each([{}, { data: null }])('rejects a missing data object (%#)', async (body) => {
    vi.stubGlobal('fetch', async () => Response.json(body));
    await expect(scopeBind(makeQuery().startAsync, { scope: fork() })(variables)).rejects.toMatchObject({
      kind: 'request',
      message: 'Missing GraphQL data',
    });
  });
});

describe('infinite query recipe', () => {
  it('follows the returned offset, stops at null and clears the pages on reset', async () => {
    const offsets: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      const offset = new URL(url).searchParams.get('offset');
      offsets.push(String(offset));
      return Response.json({
        count: 2,
        results: [],
        next: offset === '0' ? 'https://example.org/items?offset=37' : null,
      });
    });
    const feed = createPokedex();
    const scope = fork();
    const next = scopeBind(feed.fetchNextAsync, { scope });
    await scopeBind(feed.startAsync, { scope })();
    expect(scope.getState(feed.$hasNextPage)).toBe(true);
    await next();
    expect(scope.getState(feed.$pages)).toHaveLength(2);
    expect(scope.getState(feed.$hasNextPage)).toBe(false);
    expect(await next()).toBeNull();
    expect(offsets).toEqual(['0', '37']);
    scopeBind(feed.reset, { scope })();
    expect(scope.getState(feed.$pages)).toEqual([]);
  });

  it('does not request the first page again when the next URL lacks an offset', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ count: 1, results: [], next: 'https://example.org/items?limit=12' }),
    );
    const feed = createPokedex();
    const scope = fork();
    await scopeBind(feed.startAsync, { scope })();
    expect(scope.getState(feed.$hasNextPage)).toBe(false);
  });
});
