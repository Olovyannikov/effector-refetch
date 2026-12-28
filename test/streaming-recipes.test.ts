import { allSettled, fork, serialize } from 'effector';
import { afterEach, expect, it, vi } from 'vitest';
import { noticesQuery, $notices } from '../examples/sse';
import { pricesQuery, $prices, $connected } from '../examples/websocket';

class Connection {
  constructor(readonly url: string) {}
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  close = vi.fn();
  frame(data: object) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}

function connections(type: 'EventSource' | 'WebSocket') {
  const opened: Connection[] = [];
  vi.stubGlobal(
    type,
    class extends Connection {
      constructor(url: string) {
        super(url);
        opened.push(this);
      }
    },
  );
  return opened;
}
afterEach(() => vi.unstubAllGlobals());

it('requests replay from the completed snapshot and applies each SSE change once in the calling fork', async () => {
  const sources = connections('EventSource');
  const scope = fork();
  const old = { id: 1, text: 'old' };
  const notice = { id: 2, text: 'new' };
  let respond!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    () =>
      new Promise<Response>((resolve) => {
        respond = resolve;
      }),
  );
  const pending = allSettled(noticesQuery.start, { scope });
  expect(sources).toHaveLength(0);
  respond(Response.json({ cursor: 10, value: [old] }));
  await pending;
  expect(sources).toHaveLength(1);
  const [stream] = sources;
  expect(stream.url).toBe('/api/notices/stream?after=10');
  const snapshot = serialize(scope);
  const queued = stream.onmessage;
  stream.onmessage?.({ data: '{' });
  stream.frame({ cursor: 99, event: 'created', notice: {} });
  stream.frame({ cursor: 11, event: 'created', notice });
  stream.frame({ cursor: 12, event: 'created', notice });
  stream.frame({ cursor: 12, event: 'deleted', id: 2 });
  stream.frame({ cursor: 10, event: 'deleted', id: 1 });
  expect(scope.getState($notices)).toEqual([notice, old]);
  expect($notices.getState()).toEqual([]);
  stream.frame({ cursor: 13, event: 'deleted', id: 1 });
  expect(scope.getState($notices)).toEqual([notice]);
  expect(scope.getState(noticesQuery.$data)?.value).toEqual([old]);
  expect(serialize(scope)).toEqual(snapshot);
  await allSettled(noticesQuery.reset, { scope });
  expect(stream.close).toHaveBeenCalledOnce();
  expect(stream.onmessage).toBeNull();
  queued?.({ data: JSON.stringify({ cursor: 14, event: 'created', notice }) });
  expect(scope.getState($notices)).toEqual([]);
});

it('does not open a stream after an invalid snapshot or a reset during fetch', async () => {
  const sources = connections('EventSource');
  const scope = fork();
  vi.stubGlobal('fetch', async () => Response.json({ cursor: 1, value: [{}] }));
  await allSettled(noticesQuery.start, { scope });
  expect(scope.getState(noticesQuery.$status)).toBe('fail');
  let respond!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    () =>
      new Promise<Response>((resolve) => {
        respond = resolve;
      }),
  );
  const pending = allSettled(noticesQuery.start, { scope });
  const reset = allSettled(noticesQuery.reset, { scope });
  respond(Response.json({ cursor: 2, value: [] }));
  await Promise.all([pending, reset]);
  expect(sources).toEqual([]);
});

it('keeps socket status and prices local and retires the previous connection on restart', async () => {
  const sockets = connections('WebSocket');
  let cursor = 0;
  vi.stubGlobal('fetch', async () => Response.json({ cursor: ++cursor, value: { ABC: 10 } }));
  const a = fork();
  const b = fork();
  await allSettled(pricesQuery.start, { scope: a });
  await allSettled(pricesQuery.start, { scope: b });
  const [first, second] = sockets;
  expect(first.url).toMatch(/\?after=1$/);
  first.onopen?.();
  expect([a.getState($connected), b.getState($connected), $connected.getState()]).toEqual([
    true,
    false,
    false,
  ]);
  first.frame({ cursor: 2, type: 'tick', payload: { symbol: 'ABC', value: 12 } });
  first.frame({ cursor: 3, type: 'tick', payload: { symbol: 'ABC', value: 'bad' } });
  expect(a.getState($prices)).toEqual({ ABC: 12 });
  expect(b.getState($prices)).toEqual({ ABC: 10 });
  second.onopen?.();
  second.frame({ cursor: 3, type: 'snapshot', payload: { XYZ: 5 } });
  second.frame({ cursor: 2, type: 'snapshot', payload: {} });
  await allSettled(pricesQuery.start, { scope: a });
  expect(first.close).toHaveBeenCalledOnce();
  expect(first.onmessage).toBeNull();
  expect(a.getState($connected)).toBe(false);
  const third = sockets[2];
  third.onopen?.();
  first.onclose?.();
  expect(a.getState($connected)).toBe(true);
  await allSettled(pricesQuery.reset, { scope: a });
  expect(third.close).toHaveBeenCalledOnce();
  expect(a.getState($connected)).toBe(false);
  expect(a.getState($prices)).toEqual({});
  expect(b.getState($connected)).toBe(true);
  expect(b.getState($prices)).toEqual({ XYZ: 5 });
  expect(second.close).not.toHaveBeenCalled();
  second.onclose?.();
  expect(b.getState($connected)).toBe(false);
  await allSettled(pricesQuery.reset, { scope: b });
});
