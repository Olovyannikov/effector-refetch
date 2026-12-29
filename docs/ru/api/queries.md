# Запросы

```ts
import { createQuery } from 'effector-refetch';

const query = createQuery({
  effect, // Effect<Params, Result, Error> (или `handler`)
  initialData,
  enabled, // Store<boolean>
  barrier, // Barrier
  mapData,
  mapError,
  contract,
  validate, // см. «HTTP и валидация»
  retry, // number | { times, delay?, filter?, suppressIntermediateErrors? }
  cache, // true | { adapter?, namespace?, staleAfter?, key?, purge?, swr?, dedupe? }
  concurrency, // 'TAKE_LATEST' (по умолчанию) | 'TAKE_FIRST' | 'TAKE_EVERY' | 'QUEUE'
  name, // метка для devtools
});
```

Для подмены эффекта в тесте используйте `query.effect`. За попытками выполнения
и чтением кэша можно следить через [`query.inspect`](/ru/api/introspection).

## Опции

- **`effect`** — ваш `Effect<Params, Result, Error>`. `handler: async params => …` — сахар.
- **`concurrency`** — каждый принятый запрос занимает полосу до чтения кеша и удерживает её во время пауз между попытками.
  - `TAKE_LATEST` (по умолчанию) — новый запуск вытесняет предыдущий. Запоздалый ответ кеша не изменит данные и не запустит сетевой запрос.
  - `TAKE_FIRST` — игнорировать новые запуски, пока один в полёте.
  - `TAKE_EVERY` — применяются все (в `$data` побеждает последний результат).
  - `QUEUE` — следующий запрос начинает читать кеш только после успеха или окончательной ошибки предыдущего.
  - Объектная форма `{ strategy?, key?: (params) => string }` добавляет **полосы (lanes)**:
    запуски с одинаковым ключом конкурируют между собой, разные полосы независимы
    (обновление одной строки не отменяет соседние). `cancel`/`reset` затрагивают все полосы;
    `$data` остаётся один — полосы разделяют отмену, а не данные.
- **`retry`** — `number` или `{ times, delay?, filter?, suppressIntermediateErrors? }`. Каждый ретрай — реальный вызов эффекта. Хелперы: `linearDelay`, `exponentialDelay`.
- **`cache`** — `true` или конфиг (см. [кэширование](#кэширование)).
- **`enabled`** — гейт `Store<boolean>`; пока `false`, `start`/`refresh` пропускаются.
- **`barrier`** — пока [барьер](/ru/recipes/auth-barrier) закрыт, запрос ждёт до вызова `mapParams`, чтения кеша и запуска эффекта. После разблокировки актуальный запрос продолжится автоматически. К готовому запросу барьер можно подключить через [`applyBarrier(query, barrier)`](/ru/api/operators#applybarrier).
- **`refetchInterval`** — задержка в мс после завершения вызова (`number` или `Store<number>`). Положительные значения до `2_147_483_647` включительно запускают опрос, остальные приостанавливают его. См. [Авто-рефетч и поллинг](/ru/recipes/auto-refetch).
- **`timeout`** — дедлайн одной попытки в мс (`number` или `Store<number>`, 0 = выкл): если прогон превысил его, запрос в полёте прерывается и прогон **падает** (ретраится, композируется с `retry`). Не путать с `refetchInterval` (как _часто_ поллить) — `timeout` это _сколько_ может длиться одна попытка.
- **`debounce`** — подождать N мс перед запуском (`number` или `Store<number>`, 0 = выкл); более новый запуск той же полосы во время ожидания вытесняет этот до похода в сеть — честный debounce для поиска по мере ввода под TAKE_LATEST.
- **`fallback`** — значение или функция `({ error, params }) => value` на случай, когда попытки исчерпаны. [Подстановка](./operators#fallback) вызывает `finished.recovered` и оставляет кэш без изменений.
- **`structuralSharing`** — сохранять ссылочную идентичность неизменённых частей результата (меньше ре-рендеров).
- **`placeholderData`** — значение или `(prev) => …`, показываемое, пока нет реальных данных; `$isPlaceholderData` равно `true` до первого реального результата. В отличие от `initialData`, не считается закэшированным.
- **`initialData`** задаёт стартовое значение `$data`. Тип стора совпадает с типом результата после `mapData`, даже при наличии `mapParams`. Если сам результат допускает `null`, это сохраняется. `setData`, `updateData`, `getQueryData`, `setQueryData`, `update` и `optimisticUpdate` учитывают тип стора.
- **`mapData` / `mapError`** — изменяют типы публичного результата и ошибки. Исходный эффект сохраняет свои типы. См. [обработку ошибок](/ru/recipes/error-handling).
- **`source` / `mapParams`** — маппинг публичных params (+ значений сторов из `source`, читаются fork-корректно) в параметры эффекта перед каждым прогоном (см. [Маппинг параметров](#маппинг-параметров-source-mapparams)).
- **`tags`** — [`invalidateTag`](/ru/api/mutations#invalidatetag) находит запросы по тегу. По умолчанию он очищает все ключи запроса и повторяет его с последними параметрами.

### Ожидание и выполнение запроса

`$inFlight` считает принятые вызовы, которые ещё не завершились. `$pending` равен
`$inFlight > 0`. `$fetching` показывает, выполняет ли хотя бы один активный запрос
свой эффект. Например, два вызова с одинаковым ключом кэша могут ждать один ответ.

| Состояние запроса в текущем scope                  | `$inFlight` | `$pending` | `$fetching` |
| -------------------------------------------------- | ----------: | ---------- | ----------- |
| Запросов нет или идёт только `prefetch`            |           0 | `false`    | `false`     |
| Один вызов ждёт барьер, чтение кеша или `debounce` |           1 | `true`     | `false`     |
| Два вызова используют один выполняющийся эффект    |           2 | `true`     | `true`      |
| Оба ждут следующей попытки после ошибки            |           2 | `true`     | `false`     |
| Оба получили результат                             |           0 | `false`    | `false`     |

Каждый вызов в `QUEUE` учитывается с момента добавления. Повторная попытка не
увеличивает счётчик. Вызовы, которые отклонили `enabled` или `TAKE_FIRST`, в него
не попадают. После отмены, сброса или вытеснения запрос сразу перестаёт влиять
на эти сторы, даже если его транспорт продолжает работу. При гидратации все три
стора получают значения как при отсутствии запросов.

Используйте `$isInitialLoading` для скелетона при первой загрузке, а `$isRefetching`
для индикатора обновления поверх данных. Оба флага учитывают ожидание. Если виден только плейсхолдер, загрузка считается первой.
[Пример с индикаторами загрузки](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/loading-flags.ts).

Статусные флаги (совместимы с farfetched, производные от `$status`, у запросов **и** мутаций):
`$succeeded` (`'done'`), `$failed` (`'fail'`), `$finished` (завершился любым исходом).

`query.prefetch(params)` прогревает кэш под `params` **без** изменения `$data`/`$status`
(no-op без кэша, пропускает свежие записи) — например, префетч следующей страницы по hover.

Перед записью в кэш `prefetch` проверяет ответ через `contract` и `validate`. Если
проверка не прошла, состояние запроса не меняется. При чтении из своего адаптера
или `$queryCache` действуют те же проверки. Невалидная запись вызывает новый запрос
и не попадает в `$data` даже при включённом stale-while-revalidate.

::: tip keepPreviousData по умолчанию
`$data` не очищается на новый `start` — он держит предыдущий результат, пока не придёт
новый. То есть при смене параметров старые данные остаются видимыми, пока идёт новый
запрос (TanStack-овский `keepPreviousData`), из коробки. Для явной очистки — `reset()`.
:::

Разделите это между многими запросами через [фабрику](/ru/recipes/defaults).

::: tip Исключения в колбэках
Если `mapParams` или `mapData` выбрасывает исключение, запрос завершается с
[`MappingError`](/ru/recipes/error-handling#mapping-errors). При исключении в `mapError`
или `fallback` сохраняется исходная ошибка. Исключение в `validate` приводит к
`ValidationError`, а в `key` — к использованию одной полосы. Для предикатов
`connectQuery` и `invalidate` исключение равносильно `false`.
:::

## Ошибки типизированных эффектов {#effect-errors}

Операция может завершиться с `TimeoutError`, даже если у эффекта указан только
прикладной тип ошибки `E`. Это относится к запросам, мутациям, бесконечным
запросам и методам фабрики. Тип операции сразу учитывает эту возможность,
поскольку `timeout(query, ms)` меняет уже созданный запрос, а значение
`$queryDefaults.timeout` может отличаться в разных скоупах. Сам тип таймаут
не включает.

`TimeoutError` — это `RequestError` со значением `'timeout'` в полях `kind` и
`reason`. Если истекло время выполнения запроса, ошибку могут получить
`retry.filter` и `fallback`. Если на сервере истекло время ожидания барьера,
ошибка сразу попадает в `mapError`. Операция не отправляет и не повторяет запрос.

У запросов и мутаций возможны и ошибки обработки.

| Опция                                            | Дополнительная ошибка | Куда она может попасть                                                                      |
| ------------------------------------------------ | --------------------- | ------------------------------------------------------------------------------------------- |
| `contract` или `validate`                        | `ValidationError`     | `retry.filter`, `fallback` запроса, `finished.recovered.originalError` и `mapError`         |
| `mapParams` запроса или `mapData` любой операции | `MappingError`        | В `mapError`. Для этой ошибки операция пропускает повторы и подстановку запасного значения. |

Сам эффект сохраняет тип `E`. Без `mapError` типы `$error`, `finished.fail` и
`ErrorOf` учитывают возможные ошибки обработки. В `mapError` можно вернуть свою
публичную ошибку. Если функция вернёт `undefined` или выбросит исключение,
сохранится исходная ошибка. При отмене асинхронный вызов также может получить `AbortError`.

Например, если `E` равен `{ code: string }` и запрос проверяет ответ, перед
чтением `error.code` проверьте `isTimeoutError(error)` и `isValidationError(error)`.
Если `E` равен `unknown`, итоговый тип останется `unknown`. Аннотация вида
`CreateQueryConfig<P, R, E>` допускает оба этапа обработки. Для более точного
типа позвольте TypeScript вывести тип опций самостоятельно.

## Типы операций {#operation-types}

Импортируйте типы из `effector-refetch` и передавайте им `typeof` операции.
Тогда при изменении конфигурации типы обновятся вместе с ней.

```ts
import { createEffect } from 'effector';
import { createQuery, type ParamsOf, type RawResultOf, type ResultOf, type DataOf } from 'effector-refetch';

const user = createQuery({
  effect: createEffect((id: number) => ({ id, name: 'Ada' })),
  mapParams: (key: string) => Number(key),
  mapData: ({ result }) => result.name,
});

type Input = ParamsOf<typeof user>; // string
type Response = RawResultOf<typeof user>; // { id: number; name: string }
type Name = ResultOf<typeof user>; // string
type DisplayName = DataOf<typeof user>; // string | null
```

Типы колбэков одинаковы для встроенного и заранее объявленного эффекта.
Здесь `mapData` получает объект пользователя в `result` и исходный строковый
ключ в `params`. То же правило действует для `factory.createQuery`.

| Тип              | Что он извлекает                                                                                          |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| `ParamsOf<Q>`    | Публичный параметр `start` до `mapParams`                                                                 |
| `RawResultOf<Q>` | Результат эффекта до разбора по контракту и `mapData`, для ленты — одну страницу                          |
| `ResultOf<Q>`    | Успешный результат `startAsync`, для ленты — весь массив страниц                                          |
| `DataOf<Q>`      | Точный тип значения `$data`, включая кортеж из `combineQueries`                                           |
| `ErrorOf<Q>`     | Публичную ошибку `finished.fail` после `mapError`. Отмена не добавляет `AbortError`                       |
| `PageOf<Q>`      | Одну страницу бесконечного запроса                                                                        |
| `PageParamOf<Q>` | Курсор или офсет одной страницы                                                                           |
| `ItemOf<Q>`      | Элемент массива или поля `items` в результате или странице, а также элемент массива из производного стора |

Если добавить в пример `initialData: ''`, тип `DisplayName` станет `string`.
Если успешный результат сам может быть `null`, эта возможность сохранится.
Для нестандартных страниц используйте [стор элементов](/ru/api/pagination#item-types).

### Общий интерфейс `Operation` {#operation}

Используйте `Operation<Params, Result, Error, Data>` в функциях, которые принимают
`Query`, `Mutation` и `InfiniteQuery`. TypeScript выводит публичные параметры,
результат `startAsync`, ошибку после `mapError` и точный тип `$data`.

```ts
import { fork, scopeBind, type Scope } from 'effector';
import { createQuery, createMutation, createInfiniteQuery, type Operation } from 'effector-refetch';

function bindOperation<P, R, E, D>(scope: Scope, op: Operation<P, R, E, D>) {
  return {
    run: scopeBind(op.startAsync, { scope }),
    cancel: scopeBind(op.cancel, { scope }),
    getData: () => scope.getState(op.$data),
  };
}

const scope = fork();
const user = createQuery({ handler: (id: number) => ({ id }), initialData: { id: 0 } });
const save = createMutation({ handler: (name: string) => name.trim() });
const feed = createInfiniteQuery({
  handler: ({ pageParam }: { params: string; pageParam: number }) => ({ id: pageParam }),
  initialPageParam: 1,
  getNextPageParam: () => null,
});

const current = bindOperation(scope, user).getData(); // { id: number }
const saved = bindOperation(scope, save).run(' Ada '); // Promise<string>
const pages = bindOperation(scope, feed).run('news'); // Promise<{ id: number }[]>
```

Общий интерфейс даёт доступ к `start`, `startAsync`, `cancel`, `reset`, `$params`,
`$data`, `$error`, `$status` и `$pending`. Его можно передать в `useUnit`.
Если задать тип вручную, по умолчанию `Error` равен `unknown`, а `Data` равен
`Result | null`. Отклонённый при отмене вызов `startAsync` возвращает ошибку
`AbortError`, которая не попадает в `$error`.

У события `finished.done` общее поле `params`, у `finished.fail` общие поля
`params` и `error`. Для ленты `finished.done` сообщает об одной странице,
а `startAsync` возвращает весь массив страниц. Если нужны `cache`, `mutate`
или `fetchNext`, сохраните конкретный тип операции.

## Всё состояние одним объектом: `$state`

`$state` — **дискриминированный union**: матчинг по `status` сужает остальные поля,
и после проверки статуса больше не нужно `data?.`:

```ts
const state = useUnit(query.$state); // или scope.getState(query.$state)

if (state.status === 'done') {
  state.data; // Data — non-null, без каста
  state.error; // null — статически
}
if (state.status === 'fail') {
  state.error; // Error — non-null
  state.data; // Data | null — stale-данные могут остаться
}
```

Во всех вариантах `$state` доступны `pending`, `inFlight`, `fetching`, `stale`, `isInitialLoading`,
`isRefetching`, `isPlaceholderData`, `recovered`, `enabled` и три поля параметров.

### Параметры запроса, данных и ошибки

| Стор           | Поле в `$state` | Что хранит                                      |
| -------------- | --------------- | ----------------------------------------------- |
| `$params`      | `params`        | Параметры последнего запуска для повтора        |
| `$dataParams`  | `dataParams`    | Параметры запроса, который дал текущие данные   |
| `$errorParams` | `errorParams`   | Параметры запроса, ошибка которого видна сейчас |

Например, `start(1)` вернул данные, а `start(2)` завершился с ошибкой. Тогда
`dataParams` равен `1`, а `errorParams` и `params` равны `2`. Если запросы выполняются
параллельно и ответ для ID 1 приходит последним, `dataParams` будет равен `1`,
а `params` по-прежнему равен `2`.

Все три поля хранят публичные аргументы до `mapParams`. Начальные данные и
плейсхолдер не имеют параметров, поэтому `dataParams` равен `null` до первого
принятого результата, в том числе из кеша или `fallback`. Когда ошибки нет,
`errorParams` равен `null`. При `suppressIntermediateErrors: false` он также указывает
на запрос с видимой промежуточной ошибкой. Для запросов без аргументов все три
поля равны `null`.

## Изменение данных в скоупе {#scoped-writes}

`query.setData` заменяет подтверждённое значение, а `query.updateData` принимает
чистую функцию от предыдущего значения. Оба события используют тип `$data` после
`mapData`. Если `initialData` исключает `null`, записать `null` нельзя.

```ts
import { allSettled, fork, scopeBind } from 'effector';
import { createQuery } from 'effector-refetch';

const counter = createQuery({ handler: async () => 0, initialData: 0 });
const scope = fork();
await allSettled(counter.setData, { scope, params: 10 });
const edit = scopeBind(counter.updateData, { scope });
edit((prev) => prev + 1);

scope.getState(counter.$data); // 11
counter.$data.getState(); // 0
```

Функция получает данные текущего скоупа до применения оптимистичных правок.
После записи библиотека снова применяет активные правки. Если мутация завершится
ошибкой, локальное изменение сохранится.

Запись сохраняет `$dataParams` и `$status` и не запускает запрос. События записи,
`setQueryData` и `update` удаляют из кэша **только исходный ответ для отображаемой записи**.
Результат после `mapData` может иметь другую форму, поэтому библиотека не записывает
его в кэш. Следующий `start` с этим ключом загрузит данные заново, если кэш ещё пуст.

Например, если на экране осталась запись A после неудачной загрузки B, правка удалит
ключ A. Учитываются исходные `mapParams`, `source` и `cache.key`. Смена `source` сама по себе
не меняет владельца данных. При `cache.serialize: true` автоматический кэш передаёт этот
ключ вместе со снимком. Если ключ неизвестен, например до первого результата, после
`reset` или при восстановлении только данных и отдельного адаптера, правка остаётся локальной.

Оба события можно указать как `target` в `sample`. В компонентах используйте
[`useUnit(query)` или `useQuery(query)`](/ru/api/bindings). Если само значение
является функцией, передавайте её в `setData`. Помощник `setQueryData` интерпретирует
функцию как способ обновления данных.

## Императивный запуск: `startAsync`

Эффект `query.startAsync(params)` возвращает промис с результатом после `mapData`.
Каждый вызов получает собственный результат или ошибку, даже если две записи с одинаковыми
параметрами завершились в обратном порядке. Вызовы, которые [объединились в один запрос](#sharing-reads),
получают общий результат или ошибку.

В компонентах используйте `useUnit(query.startAsync)`, чтобы привязать вызов к скоупу.
В тестах и SSR проверяйте `status` результата `allSettled(query.startAsync, { scope, params })`.
При `fail` поле `value` содержит ошибку.

### Как обработать отмену {#async-abort}

Если вызов отменён или пропущен, `startAsync` и `mutation.mutateAsync` отклоняют
промис с ошибкой `AbortError`. Проверка `isAbortError` позволяет получить типизированную
причину из поля `reason` без разбора текста сообщения.

```ts
import { isAbortError } from 'effector-refetch';

async function loadUser(id: number) {
  try {
    return await userQuery.startAsync(id);
  } catch (error) {
    if (isAbortError(error) && error.reason === 'superseded') return;
    throw error;
  }
}
```

| `error.reason`    | Причина                                               | `settled.status` |
| ----------------- | ----------------------------------------------------- | ---------------- |
| `cancelled`       | Вызвали `cancel` или `reset`                          | `aborted`        |
| `superseded`      | Более новый вызов вытеснил предыдущий в той же полосе | `aborted`        |
| `take-first-busy` | `TAKE_FIRST` сохранил активный вызов                  | `aborted`        |
| `disabled`        | Проверка `enabled` заблокировала вызов                | `skipped`        |

Для операции с типом ошибки `E` событие `failData` асинхронного эффекта имеет тип
`E | AbortError`. При отмене ошибка не попадает в `$error` и `finished.fail` операции.
Таймаут считается обычной ошибкой. Для него есть проверка `isTimeoutError`.

`cancel` и `reset` отклоняют промисы вызовов, ожидающих за закрытым барьером. Сам барьер
остаётся закрытым. Другие операции и форки продолжают ждать. `allSettled` по-прежнему
ждёт завершения остальных эффектов в этом форке.

## События жизненного цикла

### Отслеживание отдельных вызовов {#run-lifecycle}

Событие `started` передаёт `{ runId, params }` до вызова `mapParams` и проверки
`enabled`. Для каждого вызова `settled` срабатывает ровно один раз с тем же ID
и исходными параметрами. Поле `status` определяет, какие ещё поля доступны.
Типы событий можно импортировать из пакета как `RunStarted<Params>` и
`RunSettled<Params, Mapped, Error, RawError>`.

| `status`    | Дополнительное поле       | Когда срабатывает                                                 |
| ----------- | ------------------------- | ----------------------------------------------------------------- |
| `done`      | `result`                  | Эффект завершился успешно или в кэше нашлись свежие данные        |
| `recovered` | `result`, `originalError` | После ошибки результат вернул `fallback`                          |
| `fail`      | `error`                   | Вызов завершился ошибкой, в том числе в `mapParams` или `mapData` |
| `skipped`   | `reason: 'disabled'`      | Запуск заблокирован через `enabled`                               |
| `aborted`   | `reason`                  | Причина отмены — `cancelled`, `superseded` или `take-first-busy`  |

```ts
query.started.watch(({ runId, params }) => console.log('Запуск', runId, params));
query.settled.watch((outcome) => {
  if (outcome.status === 'fail') console.error(outcome.runId, outcome.error);
});
```

У каждой операции в каждом скоупе Effector свой числовой счётчик. `reset` его
сохраняет. Каждый вызов `start`, `startAsync`, `refresh` или `refetch` получает
свой ID. При ретраях ID сохраняется. `prefetch` не вызывает этих событий.

Например, если `cache.dedupe` объединил два вызова в один запрос, то `settled`
сработает дважды. У каждого вызова будут свои исходные параметры и общий результат
после `mapData`. Событие `finished.finally` срабатывает один раз на запрос.
При успешной подстановке его статус равен `recovered`, а `finished.recovered`
срабатывает один раз. Оба вызова получают одну и ту же исходную ошибку
`originalError` до преобразования в `mapError`.

### События выполнения

```ts
query.finished.done; //    { params, result } — запуск успешен
query.finished.recovered; // { params, result, originalError }
query.finished.fail; //    { params, error }  — запуск упал
query.finished.finally; // { params, status: 'done' | 'recovered' | 'fail' }
query.aborted; //          { params, reason } — cancel / reset / вытеснение TAKE_LATEST / skip
```

Для **совместимости с farfetched** `finished` также отдаёт:

```ts
query.finished.success; // алиас finished.done   (то же событие)
query.finished.failure; // алиас finished.fail   (то же событие)
query.finished.skip; //    { params } — гейт `enabled` заблокировал запуск
```

`finished.skip` срабатывает только на skip по гейту `enabled` (запрос не выполнялся). Более широкое
событие `aborted` по-прежнему срабатывает на **любой** отброшенный запуск — skip, `cancel`, `reset`
и вытеснение `TAKE_LATEST`, — оставаясь надмножеством `skip`. (В отличие от farfetched,
`finished.finally` срабатывает только на `done`/`recovered`/`fail`, не на skip — отслеживайте skip через
`finished.skip` / `aborted`.)

Внутри обработчика `signal.reason` содержит нативный `DOMException` с именем
`AbortError` и сообщением `cancelled`, `superseded` или `timeout`. Проверка `isAbortError`
распознаёт только [ошибку отмены асинхронного вызова](#async-abort) из библиотеки.

`aborted` несёт типизированный `reason` — **почему** запуск был отброшен: `'cancelled'`
(явный `cancel`/`reset`), `'superseded'` (его вытеснил более новый запуск той же полосы),
`'take-first-busy'` (TAKE_FIRST отбросил при занятой полосе), `'disabled'` (гейт `enabled`
был выключен).

## Отмена: `cancel` / `reset`

```ts
query.cancel(); // отменить то, что в полёте, данные оставить
query.reset(); //  отменить то, что в полёте, и вернуться к `initial`
```

Оба — обычные `EventCallable<void>`: в компоненте идут через `useUnit`, в тестах и SSR — через
`allSettled(query.cancel, { scope })`. У мутаций та же пара.

`cancel` отменяет **все** запуски запроса, которые в полёте в текущем scope, во всех полосах
(lanes) — полосы разделяют вытеснение, а не отмену. Для каждого отброшенного запуска:

- `signal` хэндлера аборится по-настоящему, с `AbortError`, в сообщении которого `'cancelled'`;
- срабатывает `aborted` с `{ params, reason: 'cancelled' }`;
- для каждого вызова `settled` передаёт `{ status: 'aborted', reason: 'cancelled', runId, params }`.
  События `finished.done`, `finished.recovered`, `finished.fail` и `finished.finally` не срабатывают.

Что остаётся после отмены:

- **`$data` выживает.** Отмена рефетча оставляет предыдущий результат на экране; чистит данные
  `reset`.
- **`$status` возвращается к последнему _завершённому_ статусу, а не к `done`.** Отмените
  рефетч после провала — статус останется `fail`; отмените самый первый запуск — вернётся
  `initial`.
- **Оптимистичные слои, которые были в полёте, откатываются** — патч отменённой мутации не
  залипает.
- Если запрос уже завершился, `cancel` сохраняет статус и останавливает
  [опрос](/ru/recipes/auto-refetch) в текущем скоупе. Смена интервала или переключение
  `enabled` сами по себе опрос не возобновят. Для этого нужен новый запуск запроса.

`cancel` сохраняет `$params` для повтора и восстанавливает последнюю завершённую
пару данных и ошибки вместе с их параметрами. `reset` возвращает запрос
в начальное состояние и очищает все три стора параметров.

::: tip Сигнал живёт в хэндлере, а не в параметрах
`AbortSignal` запуска приходит **вторым аргументом** хэндлера —
`createRequestFx(async (params, { signal }) => …)` — через синхронный сторонний канал, и
никогда не едет внутри параметров. Параметры — это сериализуемое состояние (`$params` уезжает
через `serialize(scope)`), поэтому сигнал в параметрах ломает SSR. Чтобы отменить _снаружи_ —
аборт роутера, уход со страницы — свяжите внешний сигнал через `attachToAbortSignal`: см.
[Отмена запросов](/ru/recipes/cancellation).
:::

## Операторы

`concurrency` / `retry` / `cache` — это ещё и отдельные композируемые операторы; inline-опции
— сахар над ними. Применяйте напрямую, в том числе после создания:

```ts
import { createQuery, concurrency, retry, cache } from 'effector-refetch';

const search = createQuery({ effect: searchFx });
concurrency(search, { strategy: 'TAKE_LATEST' });
retry(search, { times: 3, delay: exponentialDelay(200) });
cache(search, { staleAfter: 30_000, purge: loggedOut });
```

## Кэширование

`cache: { adapter?, namespace?, serialize?, staleAfter?, key?, purge?, swr?, dedupe? }`

- **`serialize: true`** — включить все записи автоматического кэша в [SSR-снимок](/ru/recipes/ssr-and-testing#cache-transfer). По умолчанию выключено. Требует уникального стабильного `name`. Нельзя совмещать с `cache.adapter`.
- **`swr: true`** — отдать устаревшую запись сразу, ревалидировать в фоне (`$stale` переходит `true` → `false`).
- **`dedupe`** — [Одновременные чтения](#sharing-reads) по умолчанию объединяются. Укажите `false`, чтобы отключить объединение.
- Адаптеры: `inMemoryCache({ maxAge?, maxEntries?, onHit?, onMiss?, onExpired?, onEvicted? })` (LRU GC + события), `localStorageCache({ version?, maxAge? })` / `sessionStorageCache(...)` (поднимите `version`, чтобы инвалидировать старые данные), `voidCache`.
- **`$queryCache`** — scope-оверрайд адаптера: `fork({ values: [[$queryCache, inMemoryCache()]] })` даёт каждому query этого scope изолированный кэш (мультитенантный SSR). См. [SSR-рецепт](/ru/recipes/ssr-and-testing#изоляция-кэша-на-запрос-querycache).

При `cache: true` и `cache(query)` у каждого запроса в каждом форке свой стор Effector.
При записи копируется вся коллекция. Если ключей много, можно ограничить расход памяти
и стоимость записи с помощью `inMemoryCache({ maxEntries: 100 })`. Если передать один адаптер
нескольким форкам, они будут использовать общее хранилище. На сервере создавайте отдельный
адаптер для каждого входящего запроса.

В общем адаптере ключ включает уникальное `name` запроса и ключ по параметрам после маппинга.
У запроса без имени идентификатор действует только до перезапуска приложения. Чтобы два запроса
делили записи и очищали их вместе, задайте одинаковый `cache.namespace`. Для этого нужны общий
адаптер, одинаковые правила построения ключа и совместимый формат ответа.

```ts
const adapter = inMemoryCache();
const cache = { adapter, namespace: 'products-v1' };
const list = createQuery({ name: 'catalog', effect: listFx, cache });
const preview = createQuery({ name: 'preview', effect: previewFx, cache });
```

Событие `purge` очищает пространство имён запроса. По умолчанию [инвалидация](/ru/api/mutations#invalidate) делает то же самое. Прямой вызов
`adapter.purge()` по-прежнему очищает весь адаптер. Для своего постоянного хранилища реализуйте
`purgePrefix(prefix)` или `dump()`. Без этих методов библиотека может удалить только те ключи,
которые читала, записывала или восстанавливала через `hydrate` в этом экземпляре адаптера.

### Объединение одновременных запросов {#sharing-reads}

При включённом кэше одновременные вызовы `start` и `startAsync` одного запроса
по умолчанию делят одно чтение кэша, один запуск эффекта и общие повторные попытки.
Для этого должны совпасть ключ кэша после `mapParams`, полоса конкурентности и скоуп.
Это работает и при ожидании у барьера. После очистки кэша или изменения записи
новые вызовы с этим ключом не присоединяются к старому запуску.

| `cache.dedupe` | Обычные вызовы                           | Принудительный `refresh` или `refetch`                         |
| -------------- | ---------------------------------------- | -------------------------------------------------------------- |
| Не задан       | Объединяются с другими обычными вызовами | Обрабатываются отдельно по правилам конкурентности             |
| `false`        | Обрабатываются отдельно                  | Обрабатываются отдельно                                        |
| `true`         | Объединяются с совместимыми вызовами     | Могут присоединиться к запуску, который уже перешёл к загрузке |

Принудительное обновление всегда пропускает чтение кэша. При настройках по умолчанию
`refetch` после мутации может вытеснить предыдущий запрос в режиме `TAKE_LATEST`.
В режиме `QUEUE` каждый вызов занимает отдельное место в очереди. Вызовы `prefetch`,
запросы без кэша и мутации остаются независимыми.

У каждого вызова свой `runId` и свои события `started` и `settled`. Каждый учитывается
в `$inFlight`. Проверка и преобразование ответа используют параметры первого вызова.
Все присоединившиеся получают общий результат после `mapData` или общую ошибку.
Отмена запроса отменяет все эти вызовы. Если `mapParams` отбрасывает поле, от которого
зависит `mapData`, отключите объединение, чтобы вычислять результат для каждого вызова.

```ts
const profile = createQuery({
  effect: profileFx,
  cache: { dedupe: false },
  concurrency: 'TAKE_EVERY',
});
```

### Работа с одной записью кэша {#cache-entry}

Через `query.cache` можно прочитать, записать или удалить ответ, даже если на экране другая запись.
Все три эффекта принимают публичные параметры запроса. Запрос вызывает `mapParams` с текущим
значением `source` в этом скоупе и использует тот же ключ, пространство имён и адаптер, что и `start`.

```ts
import { fork, scopeBind } from 'effector';
import { createQuery } from 'effector-refetch';

const profile = createQuery({
  handler: (id: number) => ({ id, name: 'Ada' }),
  mapData: ({ result }) => result.name,
  cache: { staleAfter: 30_000 },
});

const scope = fork();
const write = scopeBind(profile.cache.write, { scope });
const read = scopeBind(profile.cache.read, { scope });
const remove = scopeBind(profile.cache.remove, { scope });

await write({ params: 7, value: { id: 7, name: 'Grace' } });
const entry = await read(7);
if (entry?.fresh) console.log(entry.value.name); // Grace
await remove(7);
```

- `read(params)` возвращает `null`, если записи нет или данные из внешнего кэша не прошли проверку.
  При попадании в кэш вы получите исходный ответ `value` до `mapData`, время записи `storedAt`
  в миллисекундах и признак свежести `fresh` по правилу `staleAfter`. Если в кэше сохранён `null`,
  вернётся объект с `value: null`. Чтение устаревших данных не запускает запрос.
- `write({ params, value })` запускает контракт в скоупе вызова. Если у контракта есть
  функция `parse`, в `validate` поступает результат разбора, а в кэш — исходное значение
  `value` с новой отметкой времени. При ошибке проверки эффект завершается с `ValidationError`,
  старая запись сохраняется. Если во время разбора очистить кэш в этом скоупе, ожидающая
  запись завершится с ошибкой.
- `remove(params)` удаляет только эту запись. Запоздалые ответы не отменят запись или удаление.

Эффекты не меняют `$data` и не вызывают события жизненного цикла запроса. Ошибки адаптера попадают
в `fail` вызванного эффекта. Если кэш отключён или барьер закрыл доступ, `read` возвращает `null`,
а `write` и `remove` сразу завершаются с ошибкой. Если во время чтения кэш очистили или барьер
закрылся, `read` тоже вернёт `null`. Кэш запоминает изменённые ключи до очистки пространства имён.

### Очистка при выходе из аккаунта

Чтобы сбросить все запросы фабрики и очистить их кэш одним событием, используйте
[`factory.reset`](/ru/recipes/groups-and-cache#group-reset).

`cache.purge` очищает записи и не даёт старым ответам, включая `prefetch` и `fillOnAbort`,
снова заполнить кэш. Если вызовы `prefetch` этого запроса ждут у барьера, очистка отменяет
их, даже когда барьер остаётся закрытым. Чтобы также отменить активные запуски и вернуть данные на экране
в исходное состояние, свяжите то же событие с `reset`.

```ts
import { allSettled, createEvent, fork, sample } from 'effector';
import { createQuery } from 'effector-refetch';

const loggedOut = createEvent();
const profile = createQuery({
  name: 'profile',
  handler: (id: number) => ({ id }),
  cache: { purge: loggedOut },
});
sample({ clock: loggedOut, target: profile.reset });

const scope = fork();
await allSettled(profile.start, { scope, params: 1 });
await allSettled(loggedOut, { scope });
```

При работе с асинхронным адаптером очистка ждёт уже начатых записей. Новые чтения и записи
в том же пространстве имён этого адаптера ждут окончания очистки. `allSettled` дожидается
всех удалений, даже если одно завершилось ошибкой. В этом случае запросы обходят кэш при
чтении до следующей успешной очистки. Адаптер должен возвращать промис, который завершается
после фактической записи или удаления и отклоняется при ошибке.

Такой порядок действует для операций, которыми управляют запросы в одном экземпляре библиотеки.
Прямые вызовы методов адаптера, `hydrate` и записи из других вкладок координируйте отдельно.

### Миграция ключей кэша

При обновлении с 0.27.x задайте запросам с постоянным кэшем уникальные имена, одинаковые на
сервере и клиенте. Новый формат игнорирует старые ключи. Откажитесь от прежних снимков SSR
и смените префикс хранилища, например на `localStorageCache({ prefix: 'catalog-v2:' })`.
Первый запрос заново наполнит кэш. Удалите старый префикс, когда его перестанут использовать
прежние клиенты. Передавайте снимки через `dehydrate` и `hydrate` без изменения ключей.

## Маппинг параметров (`source` / `mapParams`)

Идиома `attach({ source, mapParams })` как инлайн-опция — «запеките» статические параметры
или общее состояние приложения (id пользователя, токен) в каждый прогон, чтобы вызывающий код
передавал только то, что меняется. [Голый `attach` тоже работает](/ru/api/http#композиция-с-attach)
(включая настоящую отмену); инлайн-опция вдобавок считает ключ **кэша** от смапленных params
и экономит отдельное объявление эффекта:

```ts
const $userId = createStore('user-123');

const postsQuery = createQuery({
  effect: getPostsFx, // Effect<{ search: string; userId: string; limit: number }, Post[]>
  source: { userId: $userId }, // Store или объект Store'ов, читаются fork-корректно
  mapParams: (search: string, { userId }) => ({ search, userId, limit: 20 }),
  cache: true,
});

postsQuery.start('effector'); // эффект получит { search, userId, limit }
```

- **Публичная поверхность** query (`start` / `$params` / `finished.*` / ctx у `mapData`)
  оперирует публичными params (`'effector'`); эффект видит смапленные.
- **Ключ кэша** (и `cache.key`) считается от **смапленных** params — смена `source` даёт другой
  ключ, поэтому другому пользователю никогда не отдастся запись предыдущего.
- Каждый новый запуск, включая `refetch`, поллинг и `keepFresh`, читает `source` после открытия
  барьера. Повторные попытки используют параметры первой попытки.
- `mapParams` должен быть **чистым** — он выполняется внутри `fn` у sample.

В `createQuery` и `factory.createQuery` можно сочетать `mapParams` с синхронным или
асинхронным `handler`. Укажите `mapParams` перед `handler`, чтобы TypeScript вывел
тип аргумента обработчика. Если для преобразования достаточно параметра запуска,
`source` можно опустить.

```ts
import { createStore } from 'effector';
import { createQuery } from 'effector-refetch';

const $offset = createStore(2);
const row = createQuery({
  source: $offset,
  mapParams: (key: string, offset) => Number(key) + offset,
  handler: (id) => ({ id }),
  cache: { key: (id) => id.toFixed() },
  mapData: ({ params, result }) => ({ key: params, id: result.id }),
});

row.start('7');
```

В этом примере `handler` и `cache.key` получают число `9`. Запрос сохраняет строку
`'7'` в `$params` и передаёт её в `mapData` как `params`. Для отдельного объекта
настроек с обработчиком используйте тип `CreateQueryMappedHandlerConfig`, а с
эффектом — `CreateQueryMappedConfig`.

## Параметры и SSR: `paramsSerialize`

При автоматическом обновлении библиотека отличает явный `null` от вызова без
аргумента. Это работает при опросе, при срабатывании `keepFresh`, возврате фокуса,
восстановлении сети и `refetchOnMount`. Сторы `$params`, `$dataParams` и
`$errorParams` в обоих случаях показывают `null`. В снимке различие сохраняется
отдельно для данных и последней ошибки. Если в старом снимке этой информации
нет, отсутствующий аргумент восстанавливается как `undefined`. При
`paramsSerialize: 'ignore'` оба параметра остаются на сервере.

`serialize(scope)` сохраняет параметры данных и последней завершённой ошибки.
При гидратации `$params` восстанавливается по последнему завершённому результату
или ошибке. Параметры незавершённых запросов и промежуточных ошибок остаются
на сервере. Настройка `paramsSerialize` действует на оба набора параметров.
При обновлении удалите ранее сохранённые снимки SSR, поскольку формат ошибок
изменился. Без кодека JSON может изменить тип параметров.

```ts
// сервер
query.start({ from: new Date('2026-01-02T03:04:05Z') });
// гидрированный клиент
client.getState(query.$params); // { from: "2026-01-02T03:04:05.000Z" }  ← строка
```

Никаких предупреждений при этом нет. Типы по-прежнему обещают `Date`, так что первый же
`params.from.getTime()` ниже по коду упадёт, а `cache.key`, построенный на нём, даст **разные
ключи** по разные стороны границы — и записи, прогретые сервером, будут промахиваться, а всё
перезапрашиваться.

Дайте таким параметрам кодек:

```ts
const query = createQuery({
  effect: fetchReportFx,
  paramsSerialize: {
    write: (p) => ({ from: p.from.toISOString() }),
    read: (j) => ({ from: new Date(j.from) }),
  },
});
```

`read` может объявить ровно ту форму, которую вернул `write`, — приводить к `Json` не нужно.
Пустой стор в колбэки не попадает: `null` обрабатывается за вас. Та же опция есть у
`createMutation` и `createInfiniteQuery` (там она покрывает публичные параметры; параметры
страниц едут в `$infinite` и должны быть JSON-образными).

Это нужно всему, что является инстансом класса: `Temporal.*`, `BigInt`, `Map` / `Set`, `URL`,
доменному value-объекту.

```ts
paramsSerialize: 'ignore'; // вообще не класть параметры в пейлоад
```

Так ведёт себя farfetched (его `$lastParams` не сериализуется никогда). Цена — гидрированный
клиент больше не знает, с чем перезапрашивать, так что `refetchOnMount` / `invalidate` /
`keepFresh` будет нечего повторить, пока запрос не выполнится заново.

## Реактивный (sourced) конфиг

Опции `concurrency`, `retry.times`, `cache.staleAfter`, `timeout`, `debounce` и `enabled`
принимают стор. Каждый скоуп видит своё значение. [Отдельные операторы](/ru/api/operators#настройки-в-скоупе)
читают те же настройки в том же скоупе. Опцию `enabled` задают при создании запроса.

```ts
const $retries = createStore(0);
createQuery({ effect: fx, retry: { times: $retries, delay: exponentialDelay(200) } });
```

## connectQuery

Связь запускает только `finished.done`. Если источников несколько, у каждого
`$status` должен быть равен `done`, а `$recovered` — `false`. Пока в одном источнике
остаются подставленные данные, успех другого не запустит связанный запрос.
Это правило сохраняется после гидратации.

```ts
connectQuery({ source, fn, target, filter? });           // один источник
connectQuery({ source: { a, b }, fn, target, filter? }); // несколько (ждёт done всех)
```

`fn` получает `{ result, params }` по каждому источнику и возвращает `{ params }` для цели.

В варианте с несколькими источниками `filter` и `fn` получают для каждого
источника его `$data` вместе с `$dataParams`. Даже если ответы пришли в обратном
порядке, каждый результат сохраняет свои параметры.
