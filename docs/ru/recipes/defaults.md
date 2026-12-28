# Общие дефолты (фабрика запросов)

Фабрика `createQueryFactory` задаёт настройки при создании операций. Стор
`$queryDefaults` хранит настройки, которые можно менять в каждом скоупе.

## Настройки чтения и записи {#factory-policies}

Через `read` и `write` можно задать разные правила для запросов и мутаций в одной
фабрике. Например, новый поиск отменяет предыдущий, а изменения сохраняются по очереди.

```ts
import { createBarrier, createQueryFactory } from 'effector-refetch';

type Todo = { id: number; title: string };
const api = createQueryFactory({
  barrier: createBarrier(),
  retry: 2,
  read: { concurrency: 'TAKE_LATEST', cache: { staleAfter: 30_000 } },
  write: { concurrency: 'QUEUE' },
});

const search = api.createJsonQuery<string, Todo[]>({
  request: { url: '/api/todos', query: (text) => ({ q: text }) },
  retry: 0,
});
const save = api.createJsonMutation<Todo, Todo>({
  request: { method: 'PUT', url: ({ id }) => '/api/todos/' + id, body: (todo) => todo },
});
```

Обе операции используют общий барьер. Поиск хранит результаты в кеше 30 секунд
до устаревания и отключает повторы через `retry: 0`. У `save` своя очередь.
Для остальных запросов действует `retry: 2`. Повторы мутаций включайте явно
в самой мутации, только если запись можно безопасно повторить.

Настройки применяются в следующем порядке приоритета, начиная с самого высокого.

1. Опции конкретной операции.
2. `read` для `createQuery` и `createJsonQuery` либо `write` для `createMutation` и `createJsonMutation`.
3. Настройки верхнего уровня фабрики.

Настройки верхнего уровня продолжают работать. Например, `concurrency` на верхнем
уровне действует и на чтение, и на запись. Если нужно отменять только предыдущие
запросы на чтение, перенесите `TAKE_LATEST` в `read.concurrency`.
Значение `undefined` в настройках операции, `read` или `write` сохраняет
унаследованную настройку. Например, при `barrier: undefined` операция по-прежнему
ждёт открытия барьера фабрики. Явные `false` и `0` заменяют общую настройку.
Объекты `cache` и `retry` заменяются целиком. Если хотите сохранить
очистку кеша при выходе, укажите `purge` и в новом объекте `cache`.

## JSON-запросы и мутации {#json-factory}

Методы `factory.createJsonQuery` и `factory.createJsonMutation` принимают те же опции,
что и [отдельные JSON-конструкторы](/ru/api/http#createjsonquery). Настройки конкретной
операции имеют приоритет над настройками фабрики.

```ts
import { createEvent, createStore } from 'effector';
import { createBarrier, createQueryFactory } from 'effector-refetch';

type Todo = { id: number; title: string };
const authorized = createEvent();
const $unauthorized = createStore(true).on(authorized, () => false);
const api = createQueryFactory({
  barrier: createBarrier({ active: $unauthorized }),
  cache: { staleAfter: 30_000 },
  retry: 2,
});

const todos = api.createJsonQuery<void, Todo[]>({
  request: { url: '/api/todos' },
});
const addTodo = api.createJsonMutation<string, Todo>({
  request: { url: '/api/todos', body: (title) => ({ title }) },
});
```

Пока `$unauthorized` равен `true`, обе операции ждут. Событие `authorized` открывает
барьер в текущем скоупе. Запрос `todos` использует кеш и допускает до двух повторов.
Мутация `addTodo` отправляет один POST. Для безопасного повтора записи задайте
`retry` в самой мутации.

В `api.queries` попадают обычные и JSON-запросы на чтение. События `api.invalidate`,
`api.cancel` и `api.reset` действуют на эту группу в текущем скоупе. Например,
если вызвать `api.cancel()` до авторизации, ожидающий запрос списка отменится,
а мутация останется в очереди. Чтобы отменить и запись, вызовите `addTodo.cancel()`.

## Опрос по таймеру

Задайте общий интервал и переопределите его для одного запроса. После завершения
каждого вызова `stats` ждёт 30 секунд, а `todos` ждёт 5 секунд до следующей загрузки.
Чтобы отключить таймер, задайте `refetchInterval: 0`.

```ts
import { createQueryFactory } from 'effector-refetch';

const { createQuery } = createQueryFactory({ refetchInterval: 30_000 });
const stats = createQuery({ effect: fetchStatsFx });
const todos = createQuery({ effect: fetchTodosFx, refetchInterval: 5_000 });
```

См. пример опроса и логирования в одном скоупе в файле
[`examples/polling.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/polling.ts).

## Инвалидация группы

`factory.invalidate()` очищает кэш всех запросов фабрики и повторяет уже запускавшиеся
запросы. Укажите предикат, чтобы выбрать запросы, и [параметры инвалидации](/ru/api/mutations#invalidate),
чтобы управлять очисткой кэша и повторным запуском.

```ts
import { createQueryFactory } from 'effector-refetch';

const factory = createQueryFactory({ cache: true });
const list = factory.createQuery({ effect: fetchTodosFx });
factory.invalidate({ predicate: (query) => query === list, keys: 'current', revalidate: false });
```

## Что несёт фабрика

| Где задавать                                  | Настройки                                                           |
| --------------------------------------------- | ------------------------------------------------------------------- |
| Верхний уровень, `read` или `write`           | `concurrency`, `debug`, `barrier`                                   |
| Верхний уровень или `read`, только для чтения | `retry`, `cache`, `refetchInterval`, `structuralSharing`, `enabled` |
| Только верхний уровень                        | `resetOn`                                                           |

Опция [`resetOn`](/ru/recipes/groups-and-cache#group-reset) задаётся для всей фабрики.
Например, `createQueryFactory({ resetOn: loggedOut })` сбрасывает обычные и JSON-запросы
при выходе пользователя. Мутации сохраняют своё состояние.

## Настройки во время выполнения — `$queryDefaults`

Фабрика задаёт настройки при создании операций. При запуске запроса оставшиеся
значения берутся из `$queryDefaults` текущего скоупа. Для изменения настроек
в существующем скоупе вызовите `setQueryDefaults` через `allSettled`.

```ts
import { allSettled, fork } from 'effector';
import { $queryDefaults, setQueryDefaults } from 'effector-refetch';

const scope = fork({ values: [[$queryDefaults, { timeout: 5_000, retry: 2 }]] });
await allSettled(setQueryDefaults, { scope, params: { timeout: 0, retry: undefined } });
```

Теперь в этом скоупе отключён таймаут и по-прежнему разрешены две повторные
попытки. Пропущенные поля и `undefined` сохраняют прежние значения. Остальные
скоупы не меняются.

Явные настройки запроса, включая настройки фабрики и операторов, имеют приоритет
над стором. Если значение не задано и в сторе, применяются встроенные настройки.

| Поле          | Встроенное значение для запросов |
| ------------- | -------------------------------- |
| `concurrency` | `TAKE_LATEST`                    |
| `retry`       | 0 повторов                       |
| `staleAfter`  | `Infinity` для запросов с кэшем  |
| `timeout`     | 0, без таймаута                  |

Для повторов действует [стандартный фильтр](/ru/api/operators#retry).
У мутаций по умолчанию действует `TAKE_EVERY`. Они не наследуют `concurrency`
и `retry` из `$queryDefaults`. Заголовки для каждого скоупа показаны в
[примере общей фабрики запросов](/ru/recipes/shared-factory).
