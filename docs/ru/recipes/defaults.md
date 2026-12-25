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
Внутри `read` и `write` значение `undefined` сохраняет общую настройку, а `false` и
`0` её заменяют. Объекты `cache` и `retry` заменяются целиком. Если хотите сохранить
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

## Чтобы все запросы поллились

Тот самый кейс — одно место, где всем запросам задаётся интервал поллинга:

```ts
const { createQuery } = createQueryFactory({ refetchInterval: 30_000 });

const stats = createQuery({ effect: fetchStatsFx }); // поллит каждые 30с
const feed = createQuery({ effect: fetchFeedFx, refetchInterval: 5_000 }); // переопределили на 5с
```

См. рабочий пример [`examples/polling.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/polling.ts).

## Инвалидация группы

`factory.invalidate()` очищает кэш всех запросов фабрики и повторяет уже запускавшиеся
запросы. Укажите предикат, чтобы выбрать запросы, и [параметры инвалидации](/ru/api/mutations#invalidate),
чтобы управлять очисткой кэша и повторным запуском.

```ts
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

Нужны разные политики по областям (например, `shared/api` и `internal/api`)? Просто создайте
несколько фабрик.

::: tip Почему не глобальный клиент?
effector децентрализован — god-object `QueryClient` противоречит модели. Фабрика даёт ту же
эргономику «дефолты в одном месте», при этом каждый запрос остаётся обычным тестируемым
юнитом effector.
:::

## Runtime-дефолты: `$queryDefaults`

Фабрика работает на **этапе создания**. `$queryDefaults` — обычный стор, который читается
в **момент запуска**, поэтому тесты и SSR меняют поведение per-scope, не пересобирая
запросы — fork-корректно по построению:

```ts
import { $queryDefaults, setQueryDefaults } from 'effector-refetch';
import { fork } from 'effector';

// per-scope: тесты / SSR
const scope = fork({ values: [[$queryDefaults, { timeout: 5_000, retry: 2 }]] });

// или патч работающего приложения (семантика merge)
setQueryDefaults({ retry: 1 });
```

Поддерживаемые ключи: `concurrency`, `retry` (количество; delay 0, промежуточные ошибки
подавляются), `staleAfter` (для кэшируемых запросов), `timeout`.

Приоритет (сверху вниз):

1. собственный конфиг query — инлайн-опция, `Store`-опция, standalone-оператор,
   **включая дефолты фабрики** (фабрика задаёт опции явно при создании);
2. `$queryDefaults`;
3. встроенные значения (`TAKE_LATEST`, без ретраев, `staleAfter: Infinity`, без таймаута).

Явное значение всегда выключает слой стора — например, `timeout: 0` отключает дедлайн,
даже если задан `$queryDefaults.timeout`. Мутации фиксируют `concurrency: 'TAKE_EVERY'`
при создании, так что `$queryDefaults.concurrency` их не трогает.

Классический сценарий: дать всем запросам ретраи и дедлайн в тестах, не касаясь кода
приложения, — одно значение в `fork` вместо N правок.
