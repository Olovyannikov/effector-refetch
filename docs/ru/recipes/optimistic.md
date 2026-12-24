# Оптимистичные апдейты

Показать изменение мгновенно, откатить при ошибке, сверить с сервером при успехе — и при
желании ещё `invalidate`, чтобы подтвердить серверной правдой (паттерн в духе TanStack).

## Попробуйте вживую

Список дел поверх симулированного API (~600 мс задержки). Добавленный элемент появляется
мгновенно — приглушённым, оптимистичным — и «затвердевает», когда сервер подтверждает
запись. Включите переключатель, чтобы сервер отклонял записи, и посмотрите на откат;
добавьте несколько дел подряд — `TAKE_EVERY` держит отдельный оптимистичный слой на
каждую мутацию.

<OptimisticTodosDemo>
<template #code>

```ts
import { createQuery, createMutation, optimisticUpdate } from 'effector-refetch';

interface Todo {
  id: number;
  text: string;
  pending?: boolean; // только у оптимистичного временного элемента
}

const todosQuery = createQuery({ handler: fetchTodos }); // симулированный API, ~600мс
const addTodo = createMutation({
  handler: addTodoOnServer,
  concurrency: 'TAKE_EVERY', // параллельные добавления — у каждого свой оптимистичный слой
});

optimisticUpdate({
  query: todosQuery,
  on: addTodo,
  // применяется мгновенно на addTodo.mutate(text)
  update: ({ data, params }) => [...(data ?? []), { id: 0, text: params, pending: true }],
  // сверить временный элемент с серверным результатом при успехе
  commit: ({ data, result }) => (data ?? []).map((t) => (t.pending && t.text === result.text ? result : t)),
  // rollbackOnFailure: true (по умолчанию) — упавшее добавление снимает ТОЛЬКО свой слой
});

addTodo.mutate('Купить молоко'); // появляется сразу; коммит или откат через ~600мс
```

</template>
</OptimisticTodosDemo>

## Паттерн

```ts
import { createQuery, createMutation, optimisticUpdate, invalidate } from 'effector-refetch';

const todosQuery = createQuery({ effect: fetchTodosFx });
const addTodo = createMutation({ effect: addTodoFx });

optimisticUpdate({
  query: todosQuery,
  on: addTodo,
  // применяется сразу на addTodo.mutate(...)
  update: ({ data, params }) => [{ id: -1, text: params.text, pending: true }, ...(data ?? [])],
  // сверить временный элемент с серверным результатом при успехе
  commit: ({ data, result }) => (data ?? []).map((t) => (t.id === -1 ? result : t)),
  // rollbackOnFailure по умолчанию true
});

// дополнительно сверяемся с серверной правдой
invalidate({ on: addTodo, refetch: todosQuery });

addTodo.mutate({ text: 'Купить молоко' });
```

## Дождаться своей очереди

Выберите `applyOn: 'execute'`, если интерфейс должен показывать только начатые
записи. Например, пользователь дважды переименовал задачу. Пока второе изменение
ждёт в очереди, на экране остаётся первое название. Это правило действует и во
время повторных попыток первой мутации.

```ts
const rename = createMutation({ effect: renameFx, concurrency: 'QUEUE' });

optimisticUpdate({
  query: todosQuery,
  on: rename,
  applyOn: 'execute',
  update: ({ data, params }) =>
    (data ?? []).map((todo) => (todo.id === params.id ? { ...todo, text: params.text } : todo)),
});
```

Если барьер задержал переименование в списке A, а пользователь открыл список B,
после разблокировки правка останется привязанной к A. Вызов `todosQuery.reset`
во время ожидания отсоединяет правку, даже если пользователь снова откроет A
до запуска эффекта.

## Как это работает

В каждом `fork` все вызовы `optimisticUpdate` для одного запроса используют общий
список правок. Очередная правка привязывается к ключу видимой записи при принятии
мутации. Для обычного запроса ключ вычисляется из параметров после `mapParams`
с учётом `cache.key`. Для бесконечного запроса используются параметры списка.

Если перейти с фильтра A на B, правка A не попадёт в данные B. При возврате к A
незавершённая правка снова появится поверх полученных данных. В SSR передаются
только подтверждённые данные.

- Если запуски A и B приняты в таком порядке, а B завершился раньше, его результат остаётся после A. Это работает и при одинаковых параметрах.
- При ошибке A его правка исчезает, а подтверждённый результат B сохраняется. Отмена мутации затрагивает только её незавершённые запуски.
- Если новый ответ уже содержит добавленный элемент, используйте [`isApplied` с клиентским ID](/ru/api/mutations#optimisticupdate). Без этой проверки библиотека повторно применяет правку к обновлённым данным.
- `todosQuery.reset` отсоединяет все правки. Даже если сразу загрузить тот же список, поздний ответ старой мутации не изменит его.

Пример для запуска — [`examples/optimistic-parallel.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/optimistic-parallel.ts).
