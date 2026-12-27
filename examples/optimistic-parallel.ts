/** Run with npx tsx examples/optimistic-parallel.ts */
import { allSettled, fork } from 'effector';
import { createTodoList, type Todo } from './optimistic-todos';

const rows: Todo[] = [{ id: 1, clientId: 'original', text: 'Buy milk' }];
const { todosQuery, addTodo } = createTodoList(
  async () => [...rows],
  async (draft) => {
    // Reply to the second add first, then reject the first one.
    await new Promise((resolve) => setTimeout(resolve, draft.clientId === 'first' ? 100 : 10));
    if (draft.clientId === 'first') throw new Error('Rejected');
    const saved = { ...draft, id: rows.length + 1 };
    rows.push(saved);
    return saved;
  },
);

async function main() {
  const scope = fork();
  await allSettled(todosQuery.start, { scope });
  const pending = ['first', 'second'].map((clientId) =>
    allSettled(addTodo.mutate, { scope, params: { clientId, text: 'Walk the dog' } }),
  );
  console.log('optimistic:', scope.getState(todosQuery.$data));
  await Promise.all(pending);
  console.log('settled:', scope.getState(todosQuery.$data));
}

main();
