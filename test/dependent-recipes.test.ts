import { allSettled, fork } from 'effector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadCharacter } from '../examples/character-loader';
import { characterQuery, originQuery } from '../examples/character-queries';

const locationUrl = 'https://rickandmortyapi.com/api/location/1';
const location = { name: 'Earth', dimension: 'C-137' };

function character(id: number) {
  return Response.json({ id, name: 'Character ' + id, origin: { url: id === 1 ? locationUrl : '' } });
}

function holdRequest() {
  let release!: (response: Response) => void;
  let notify!: (signal: AbortSignal) => void;
  const started = new Promise<AbortSignal>((resolve) => {
    notify = resolve;
  });
  const reply = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const handler = (_url: string, init: RequestInit) => {
    notify(init.signal!);
    return reply;
  };
  return { started, release, handler };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('dependent queries recipe', () => {
  it('clears the previous location even when the new character has no origin', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(character(1))
      .mockResolvedValueOnce(Response.json(location))
      .mockResolvedValueOnce(character(2));
    vi.stubGlobal('fetch', fetch);
    const scope = fork();
    await allSettled(characterQuery.start, { scope, params: 1 });
    expect(scope.getState(originQuery.$data)).toEqual(location);
    await allSettled(characterQuery.start, { scope, params: 2 });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(scope.getState(originQuery.$data)).toBeNull();
    expect(scope.getState(originQuery.$status)).toBe('initial');
  });

  it('aborts the old origin before a new character resolves and ignores a late reply', async () => {
    const old = holdRequest();
    const next = holdRequest();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(character(1))
        .mockImplementationOnce(old.handler)
        .mockImplementationOnce(next.handler),
    );
    const scope = fork();
    const first = allSettled(characterQuery.start, { scope, params: 1 });
    const signal = await old.started;
    const second = allSettled(characterQuery.start, { scope, params: 2 });
    await next.started;
    const aborted = signal.aborted;
    old.release(Response.json(location));
    next.release(character(2));
    await Promise.all([first, second]);
    expect(aborted).toBe(true);
    expect(scope.getState(originQuery.$data)).toBeNull();
    expect(scope.getState(characterQuery.$data)?.id).toBe(2);
  });

  it('restores the matching location when both queries hit cache', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(character(1))
      .mockResolvedValueOnce(Response.json(location))
      .mockResolvedValueOnce(character(2));
    vi.stubGlobal('fetch', fetch);
    const scope = fork();
    for (const id of [1, 2, 1]) await allSettled(characterQuery.start, { scope, params: id });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://rickandmortyapi.com/api/character/1',
      locationUrl,
      'https://rickandmortyapi.com/api/character/2',
    ]);
    expect(scope.getState(originQuery.$data)).toEqual(location);
  });
});

describe('cancellation recipe', () => {
  it('skips work when the loader signal is already aborted', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(character(2));
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    controller.abort();
    await loadCharacter(2, controller.signal);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('aborts the source without starting the target', async () => {
    const held = holdRequest();
    const fetch = vi.fn(held.handler);
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    const result = loadCharacter(1, controller.signal);
    const signal = await held.started;
    controller.abort();
    held.release(character(1));
    await result;
    expect(signal.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('cancels the target in one loader only and detaches the listener on completion', async () => {
    const a = holdRequest();
    const b = holdRequest();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(character(1))
        .mockImplementationOnce(a.handler)
        .mockResolvedValueOnce(character(1))
        .mockImplementationOnce(b.handler),
    );
    const left = new AbortController();
    const right = new AbortController();
    const dispose = vi.spyOn(right.signal, 'removeEventListener');
    const first = loadCharacter(1, left.signal);
    const signalA = await a.started;
    const second = loadCharacter(1, right.signal);
    const signalB = await b.started;
    left.abort();
    a.release(Response.json(location));
    b.release(Response.json(location));
    const [cancelled, completed] = await Promise.all([first, second]);
    expect(signalA.aborted).toBe(true);
    expect(signalB.aborted).toBe(false);
    expect(fork(cancelled).getState(originQuery.$data)).toBeNull();
    expect(fork(completed).getState(originQuery.$data)).toEqual(location);
    expect(dispose).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});
