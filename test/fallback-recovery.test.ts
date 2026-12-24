import { allSettled, createEffect, createWatch, fork, serialize } from 'effector';
import { expect, it, vi } from 'vitest';
import { attachQueryLogger, connectQuery, createQuery, type QueryLogEntry } from '../src';

it('keeps recovery out of success triggers in both completion orders and across hydration', async () => {
  const source = createQuery({
    name: 'recovered-source',
    effect: createEffect((id: number) => {
      if (!id) throw new Error('private');
      return id;
    }),
    fallback: -1,
  });
  const other = createQuery({ effect: createEffect(() => true) });
  const single = vi.fn(() => 'single');
  const multi = vi.fn(() => 'multi');
  connectQuery({ source, target: createQuery({ effect: createEffect(single) }) });
  connectQuery({ source: { source, other }, target: createQuery({ effect: createEffect(multi) }) });
  const scope = fork();
  const fired = vi.fn();
  createWatch({ unit: source['@@trigger']().fired, scope, fn: fired });
  await allSettled(other.start, { scope });
  await allSettled(source.start, { scope, params: 0 });
  await allSettled(other.start, { scope });
  expect(fired).not.toHaveBeenCalled();
  expect(single).not.toHaveBeenCalled();
  expect(multi).not.toHaveBeenCalled();
  const values = serialize(scope);
  expect(JSON.stringify(values)).not.toContain('private');
  const client = fork({ values });
  await allSettled(other.start, { scope: client });
  expect(multi).not.toHaveBeenCalled();
  expect(client.getState(source.$state)).toMatchObject({ status: 'done', data: -1, recovered: true });
  expect(client.getState(source['@@unitShape']().recovered)).toBe(true);
  await allSettled(source.start, { scope: client, params: 1 });
  expect(client.getState(source.$recovered)).toBe(false);
  expect(single).toHaveBeenCalledTimes(1);
  expect(multi).toHaveBeenCalledTimes(1);
  expect(scope.getState(source.$recovered)).toBe(true);
  await allSettled(source.reset, { scope });
  expect(scope.getState(source.$recovered)).toBe(false);
});

it('reports the mapped value and raw cause once without logging the cause', async () => {
  const originalError = { private: true };
  const mapError = vi.fn(() => 'public');
  const query = createQuery({
    effect: createEffect(async (_: string): Promise<number> => {
      throw originalError;
    }),
    fallback: 42,
    mapData: ({ result }) => ({ value: result }),
    mapError,
  });
  const scope = fork();
  const log: QueryLogEntry[] = [];
  const stop = attachQueryLogger(query, { scope, handler: (entry) => log.push(entry), now: () => 1 });
  const recovered = vi.fn();
  createWatch({ unit: query.finished.recovered, scope, fn: recovered });
  const result = await allSettled(query.startAsync, { scope, params: 'a' });
  stop();
  expect(result).toEqual({ status: 'done', value: { value: 42 } });
  expect(query.inspect.recovered).toBe(query.finished.recovered);
  expect(recovered).toHaveBeenCalledTimes(1);
  expect(recovered.mock.calls[0][0].originalError).toBe(originalError);
  expect(recovered.mock.calls[0][0].result).toBe(scope.getState(query.$data));
  expect(mapError).not.toHaveBeenCalled();
  expect(log[log.length - 1]).toEqual({ query: 'query', params: 'a', type: 'recovered', durationMs: 0 });
});
