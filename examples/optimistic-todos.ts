import { createMutation, createQuery, optimisticUpdate } from 'effector-refetch';

export type Draft = { clientId: string; text: string };
export type Todo = Draft & { id: number; pending?: boolean };

export function createTodoList(fetchTodos: () => Promise<Todo[]>, save: (draft: Draft) => Promise<Todo>) {
  const todosQuery = createQuery<void, Todo[]>({ handler: fetchTodos, cache: true });
  const addTodo = createMutation({ handler: save, concurrency: 'TAKE_EVERY' });

  optimisticUpdate({
    query: todosQuery,
    on: addTodo,
    isApplied: ({ data, params }) => !!data?.some((todo) => todo.clientId === params.clientId),
    update: ({ data, params }) => [...(data ?? []), { ...params, id: 0, pending: true }],
    commit: ({ data, params, result }) =>
      (data ?? []).map((todo) => (todo.clientId === params.clientId ? result : todo)),
  });

  return { todosQuery, addTodo };
}
