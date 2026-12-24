import { allSettled, createStore, fork } from 'effector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createContract,
  createJsonMutation,
  createJsonQuery,
  createJsonRequestFx,
  ValidationError,
} from '../src';

const request = { url: '/export' };

function serve(response: Response) {
  const fetch = vi.fn(async () => response);
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('explicit HTTP response formats', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps JSON as the default and supports explicit JSON', async () => {
    for (const response of [undefined, { format: 'json' as const }]) {
      serve(new Response('{"ok":true}'));
      const query = createJsonQuery({ request, response });
      expect(await allSettled(query.startAsync, { scope: fork() })).toEqual({
        status: 'done',
        value: { ok: true },
      });
    }
  });

  it.each(['', 'false', 'Привет!'])('validates and maps text %j without parsing JSON', async (text) => {
    serve(new Response(text, { headers: { 'Content-Type': 'application/json' } }));
    const steps: string[] = [];
    const query = createJsonQuery({
      request,
      response: {
        format: 'text',
        contract: createContract<string>({
          isData: (raw) => {
            steps.push('contract');
            return typeof raw === 'string';
          },
        }),
      },
      validate: ({ result }) => {
        steps.push('validate');
        return result === text;
      },
      mapData: ({ result }) => {
        steps.push('map');
        return result?.length ?? -1;
      },
      initialData: -1,
    });
    const scope = fork();
    expect(await allSettled(query.startAsync, { scope })).toEqual({ status: 'done', value: text.length });
    expect(scope.getState(query.$data)).toBe(text.length);
    expect(steps).toEqual(['contract', 'validate', 'map']);
  });

  it('returns a Blob while sending a JSON write', async () => {
    const fetch = serve(
      new Response(new Uint8Array([0, 255, 42]), { headers: { 'Content-Type': 'image/png' } }),
    );
    const save = createJsonMutation({
      request: { ...request, body: (id: number) => ({ id }) },
      response: { format: 'blob' },
    });
    const scope = fork();
    await allSettled(save.mutate, { scope, params: 7 });
    expect(fetch).toHaveBeenCalledWith(
      request.url,
      expect.objectContaining({ method: 'POST', body: '{"id":7}' }),
    );
    const blob = scope.getState(save.$data);
    expect(blob).toBeInstanceOf(Blob);
    expect(blob?.type).toBe('image/png');
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(new Uint8Array([0, 255, 42]));
  });

  it('reads ArrayBuffer bytes in a sourced request effect', async () => {
    const fetch = serve(new Response(new Uint8Array([255, 0, 254])));
    const url = createStore('/default');
    const effect = createJsonRequestFx({ url }, { format: 'arrayBuffer', name: 'download' });
    const scope = fork({ values: [[url, '/scoped']] });
    const result = await allSettled(effect, { scope });
    expect(fetch).toHaveBeenCalledWith('/scoped', expect.anything());
    expect(result).toEqual({ status: 'done', value: new Uint8Array([255, 0, 254]).buffer });
  });

  it.each([204, 205])('returns null for %i without reading the body', async (status) => {
    for (const format of ['text', 'blob', 'arrayBuffer'] as const) {
      const response = new Response(null, { status });
      const read = vi.spyOn(response, format);
      serve(response);
      const effect = createJsonRequestFx(request, { format });
      expect(await allSettled(effect, { scope: fork() })).toEqual({ status: 'done', value: null });
      expect(read).not.toHaveBeenCalled();
    }
  });

  it('cancels while the selected body reader is pending', async () => {
    let reading!: () => void;
    const started = new Promise<void>((resolve) => {
      reading = resolve;
    });
    const fetch = vi.fn(async (_url: string, { signal }: { signal: AbortSignal }) => {
      const response = new Response('ok');
      vi.spyOn(response, 'arrayBuffer').mockImplementation(
        () =>
          new Promise<ArrayBuffer>((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            reading();
          }),
      );
      return response;
    });
    vi.stubGlobal('fetch', fetch);
    const query = createJsonQuery({ request, response: { format: 'arrayBuffer' }, retry: 2 });
    const scope = fork();
    const pending = allSettled(query.startAsync, { scope });
    await started;
    await allSettled(query.cancel, { scope });
    expect(await pending).toMatchObject({
      status: 'fail',
      value: { name: 'AbortError', reason: 'cancelled' },
    });
    expect(scope.getState(query.$error)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects unknown reader names during setup for JavaScript callers', () => {
    // @ts-expect-error a Response method outside the supported formats
    expect(() => createJsonRequestFx(request, { format: 'clone' })).toThrow(TypeError);
  });

  it('keeps HTTP errors and Retry-After independent of the success decoder', async () => {
    serve(new Response('{"reason":"busy"}', { status: 503, headers: { 'Retry-After': '4' } }));
    const effect = createJsonRequestFx(request, { format: 'blob' });
    expect(await allSettled(effect, { scope: fork() })).toMatchObject({
      status: 'fail',
      value: { kind: 'http', status: 503, retryAfterMs: 4000, data: { reason: 'busy' } },
    });
  });

  it('classifies a non-JSON reader exception as a body failure and never replays the write', async () => {
    const cause = new SyntaxError('reader failed');
    const response = new Response('ok');
    vi.spyOn(response, 'text').mockRejectedValue(cause);
    const fetch = serve(response);
    const save = createJsonMutation({
      request,
      response: { format: 'text' },
      retry: { times: 2, filter: () => true },
    });
    const scope = fork();
    await allSettled(save.mutate, { scope });
    expect(scope.getState(save.$error)).toMatchObject({ kind: 'body', reason: 'body', cause });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not repeat a successful write after failed validation', async () => {
    const fetch = serve(new Response('ok'));
    const save = createJsonMutation({
      request,
      response: { format: 'text' },
      validate: () => false,
      retry: { times: 2, filter: () => true },
    });
    const scope = fork();
    await allSettled(save.mutate, { scope });
    expect(scope.getState(save.$error)).toBeInstanceOf(ValidationError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
