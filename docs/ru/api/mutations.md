# Мутации и инвалидация

## createMutation

Мутация — это «пишущий» вариант запроса: тот же effect-first движок (статус, retry,
concurrency, жизненный цикл) без cache/refresh/stale, плюс алиас `mutate`. Concurrency по
умолчанию `TAKE_EVERY`, чтобы независимые записи не отменяли друг друга.

Мутация не наследует `retry` от фабрики и `$queryDefaults`. Для безопасной повторной
записи укажите `retry` в конфигурации или вызовите [`retry(save, 1)`](/ru/api/operators#retry).
При необходимости передавайте один ключ идемпотентности для всех попыток одной записи.

```ts
import { createMutation } from 'effector-refetch';

const addTodo = createMutation({ effect: addTodoFx, retry: 2 });
addTodo.mutate({ text: 'Купить молоко' });
```

Предоставляет `{ start, mutate, reset, cancel, $data, $error, $status, $pending, $inFlight, $fetching, $params,
$dataParams, $errorParams, started, settled, finished, aborted }` и работает с `useUnit(mutation)`.

Для подмены эффекта в тесте используйте `mutation.effect`. События
[`mutation.inspect`](/ru/api/introspection) поддерживает и `attachQueryLogger`.

События [`started` и `settled`](/ru/api/queries#run-lifecycle) позволяют связать
каждую запись с её результатом по `runId`, даже если две одинаковые записи
завершились в обратном порядке. `mutate` и `mutateAsync` — алиасы `start` и
`startAsync`. Для одной записи достаточно одной цели. Если указать и `start`,
и `mutate` в одном `sample`, при стандартной стратегии `TAKE_EVERY` произойдут две записи.

Если запись отменена или пропущена, `mutateAsync` отклоняет промис с ошибкой
[`AbortError`](/ru/api/queries#async-abort). После проверки `isAbortError(error)` причина доступна
в `error.reason`. Событие `finished.fail` при этом не срабатывает.

Если две записи ждут закрытый барьер, `$inFlight` равен `2`, `$pending` — `true`,
а `$fetching` — `false`. Когда первая запись начнёт выполнять эффект, `$fetching`
станет `true`. Каждая запись уменьшает счётчик при завершении или отмене.

При параллельной записи `$params` хранит параметры последнего запуска. Если запись B
успешна, а затем запись A завершается с ошибкой, в `$dataParams` будут параметры B,
а в `$errorParams` — параметры A. В `useUnit(mutation)` это поля `dataParams` и `errorParams`.

`cancel` / `reset` ведут себя ровно как у запроса: запись в полёте аборится по-настоящему,
`optimisticUpdate` в полёте откатывается, а `$status` возвращается к последнему завершённому
значению. Полная семантика — в [Отмене](/ru/api/queries#отмена-cancel-reset), а как связать с
ней внешний аборт (роутер, закрывающийся диалог) — в
[Отмене запросов](/ru/recipes/cancellation).

### Типы встроенного эффекта

В `createMutation` и `factory.createMutation` можно создать эффект прямо
в конфигурации. В этом примере TypeScript выводит для `result` тип
`{ title: string }`, для `params` — `string`, а для результата `mutateAsync` — `Promise<string>`.

```ts
import { createEffect } from 'effector';
import { createQueryFactory } from 'effector-refetch';

const factory = createQueryFactory();
const rename = factory.createMutation({
  effect: createEffect(async (title: string) => ({ title: title.trim() })),
  validate: ({ result }) => result.title.length > 0,
  mapData: ({ result }) => result.title,
  mapError: ({ error, params }) => ({ title: params, message: error.message }),
});
```

## invalidate

Инвалидация срабатывает после успешной мутации, запроса или эффекта, а также по событию.
В `on` и `refetch` можно передать один юнит или массив. Необязательный `filter` проверяет
данные триггера до изменения кэша.

```ts
import { invalidate } from 'effector-refetch';

invalidate({ on: addTodo, refetch: todosQuery });
invalidate({ on: rename, refetch: profile, keys: 'current', filter: ({ result }) => result.changed });
```

### Что обновлять

Для обычных запросов `invalidate`, `invalidateTag` и `factory.invalidate` поддерживают общие параметры.

| Параметр                     | Поведение                                                                                                                         |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `keys: 'all'` (по умолчанию) | Очистить пространство имён запроса, включая другие фильтры и записи из `prefetch`. Повторить запрос с последними параметрами.     |
| `keys: 'current'`            | Удалить из кэша только ключ отображаемой записи. Если известны её публичные параметры, повторить запрос с ними.                   |
| `revalidate: false`          | Удалить выбранные записи из кэша и выставить `$stale` у запускавшегося запроса. Сохранить `$data` на экране до следующего чтения. |

По умолчанию повторный запрос запускается сразу, если `$status` отличается от `initial`.
Один только `prefetch` не запускает повторный запрос. В этом случае при `keys: 'current'`
нет видимой записи для удаления. Повторный запрос вычисляет `mapParams` с текущим
значением `source`. Незавершённые оптимистичные правки остаются привязаны к исходным записям.

**Миграция.** Раньше явная инвалидация и инвалидация через фабрику обновляли только
последние параметры. Чтобы оставить в кэше другие фильтры, укажите `keys: 'current'`.
При выходе из аккаунта используйте `factory.reset`, чтобы очистить видимые данные
и отсоединить незавершённые правки.

## invalidateTag

Теги позволяют обновлять запросы из других модулей. Достаточно совпадения одного тега.

```ts
import { invalidateTag, createQuery } from 'effector-refetch';

const todosQuery = createQuery({ effect: fetchTodosFx, cache: true, tags: ['todos'] });
invalidateTag('todos');
invalidateTag(['todos', 'stats']);
invalidateTag({ tags: 'todos', keys: 'current', revalidate: false });
```

Строка и массив используют параметры по умолчанию. Подписчикам `invalidateTag`
нужно учитывать и объектную форму из `InvalidateTagPayload`. У бесконечной ленты совпадение тега
очищает [кеш окон](/ru/api/pagination#кеширование-окон-по-фильтрам) и вызывает `refetchAll`
для выбранного фильтра. Укажите `keys: 'current'`, чтобы удалить только текущее окно из
кеша. При `revalidate: false` лента сохраняет видимые страницы и ждёт следующего запуска.

## update

Патчит `$data` запроса прямо из результата — без рефетча:

```ts
import { update } from 'effector-refetch';

update({ query: todosQuery, on: addTodo, fn: ({ data, result }) => [...(data ?? []), result] });
```

Для обычного запроса `update` удаляет из кэша исходный ответ
[отображаемой записи](/ru/api/queries#scoped-writes). Остальные ключи сохраняются.

## optimisticUpdate

Параметр `applyOn` определяет, когда правка появится в `$data`.

- `'accept'` (по умолчанию) показывает правку сразу после принятия мутации, даже если она ждёт в очереди или за барьером.
- `'execute'` дожидается первого запуска эффекта. При повторах правка сохраняется в одном экземпляре. Если мутацию отменили до запуска, правка не появится даже при `rollbackOnFailure: false`.

Оба режима запоминают видимую запись и порядок правок при принятии мутации.
С помощью `isApplied` можно узнать вставку, которая уже появилась в обновлённом списке.

```ts
import { optimisticUpdate } from 'effector-refetch';

optimisticUpdate({
  query: todosQuery,
  on: addTodo,
  isApplied: ({ data, params }) => !!data?.some((t) => t.clientId === params.clientId),
  update: ({ data, params }) => [{ ...params, pending: true }, ...(data ?? [])],
  commit: ({ data, params, result }) =>
    (data ?? []).map((t) => (t.clientId === params.clientId ? result : t)),
});

addTodo.mutate({ clientId: crypto.randomUUID(), text: 'Купить молоко' });
```

- Необязательный `isApplied` проверяет данные перед применением правки. Если он вернул `true`, библиотека пропустит `update` и `commit` для этих данных.
- `commit` получает результат мутации после `mapData`. Без `commit` остаётся результат `update`. Все три функции должны быть чистыми, так как могут вызываться повторно.
- Ошибка или отмена убирает правку конкретного запуска. Чтобы сохранить её, задайте `rollbackOnFailure: false`. Сброс самого запроса отсоединяет все его правки.
- Пока мутация выполняется, запись остаётся в кэше. При откате она тоже сохраняется. При успехе удаляется только ключ, с которым правка была связана в начале мутации, даже если пользователь уже переключил фильтр.
- Чтобы при успехе очистить кэш других фильтров и обновить список, добавьте `invalidate({ on: addTodo, refetch: todosQuery })`.

Подробнее о [параллельных правках](/ru/recipes/optimistic).
