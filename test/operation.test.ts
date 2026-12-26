import { allSettled, createWatch, fork } from 'effector';
import { expect, it, vi } from 'vitest';
import { createQuery, createMutation, createInfiniteQuery, type Operation } from '../src';

it('shares the original units and runs each operation in the selected scope', async () => {
  const read = createQuery({ handler: (id: number) => id, initialData: 0 });
  const save = createMutation({ handler: (id: number) => id.toString() });
  const feed = createInfiniteQuery({
    handler: ({ params, pageParam }: { params: number; pageParam: number }) => params + pageParam,
    initialPageParam: 1,
    getNextPageParam: () => null,
  });
  const scope = fork();
  const other = fork();

  async function check<R, E, D>(op: Operation<number, R, E, D>, result: R, initial: D) {
    const shape = op['@@unitShape']();
    expect(shape.start).toBe(op.start);
    expect(shape.startAsync).toBe(op.startAsync);
    expect(shape.cancel).toBe(op.cancel);
    expect(shape.reset).toBe(op.reset);
    expect(shape.pending).toBe(op.$pending);
    expect(shape.data).toBe(op.$data);
    expect(shape.status).toBe(op.$status);
    expect(shape.error).toBe(op.$error);
    const done = vi.fn();
    createWatch({ unit: op.finished.done, scope, fn: done });
    expect(await allSettled(op.startAsync, { scope, params: 7 })).toEqual({ status: 'done', value: result });
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ params: 7 }));
    expect(scope.getState(op.$params)).toBe(7);
    expect(scope.getState(op.$data)).toEqual(result);
    expect(other.getState(op.$data)).toEqual(initial);
    await allSettled(op.reset, { scope });
    expect(scope.getState(op.$data)).toEqual(initial);
    expect(scope.getState(op.$status)).toBe('initial');
  }
  await check(read, 7, 0);
  await check(save, '7', null);
  await check(feed, [8], []);
});
