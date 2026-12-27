import { createWatch, fork, scopeBind } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import { createTodoList, type Draft, type Todo } from '../examples/optimistic-todos';
import { deferredEffect } from './support/harness';

const first = { clientId: 'A', text: 'Buy milk' };
const second = { ...first, clientId: 'B' };

function setup() {
  const writes = deferredEffect<Draft, Todo>();
  const fetchTodos = vi.fn(async (): Promise<Todo[]> => []);
  const { todosQuery, addTodo } = createTodoList(fetchTodos, writes.fx);
  const scope = fork();
  return {
    writes,
    fetchTodos,
    read: scopeBind(todosQuery.startAsync, { scope }),
    cached: scopeBind(todosQuery.cache.read, { scope }),
    add: scopeBind(addTodo.mutateAsync, { scope }),
    refresh: () =>
      new Promise<void>((resolve) => {
        const stop = createWatch({
          scope,
          unit: todosQuery.finished.done,
          fn: () => {
            stop();
            resolve();
          },
        });
        scopeBind(todosQuery.refetch, { scope })();
      }),
    data: () => scope.getState(todosQuery.$data),
  };
}

describe('optimistic todo recipe', () => {
  it('commits only the matching equal-text row when the second response arrives first', async () => {
    const { read, add, data, writes } = setup();
    await read();
    const a = add(first);
    const b = add(second);
    const saved = { ...second, id: 7 };
    writes.resolve(1, saved);
    await b;
    expect(data()).toEqual([{ ...first, id: 0, pending: true }, saved]);
    writes.reject(0);
    await expect(a).rejects.toThrow('rejected');
    expect(data()).toEqual([saved]);
  });

  it('keeps the previous cache on rollback and evicts it after a normalized success', async () => {
    const { read, add, data, writes, cached, fetchTodos } = setup();
    await read();
    const rejected = add(first);
    expect((await cached())?.value).toEqual([]);
    writes.reject(0);
    await expect(rejected).rejects.toThrow('rejected');
    expect(data()).toEqual([]);
    await read();
    expect(fetchTodos).toHaveBeenCalledTimes(1);

    const accepted = add({ ...second, text: ' Buy milk ' });
    const saved = { ...second, id: 8 };
    writes.resolve(1, saved);
    await accepted;
    expect(data()).toEqual([saved]);
    expect(await cached()).toBeNull();
    fetchTodos.mockResolvedValue([saved]);
    await read();
    expect(fetchTodos).toHaveBeenCalledTimes(2);
    expect(data()).toEqual([saved]);
  });

  it('does not duplicate a row already returned by a refresh during the write', async () => {
    const { read, add, data, writes, fetchTodos, refresh } = setup();
    await read();
    const pending = add(first);
    const saved = { ...first, id: 9 };
    fetchTodos.mockResolvedValue([saved]);
    await refresh();
    expect(data()).toEqual([saved]);
    writes.resolve(0, saved);
    await pending;
    expect(data()).toEqual([saved]);
  });
});
