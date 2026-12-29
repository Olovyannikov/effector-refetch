# HTTP и валидация

## createRequestFx

Оборачивает HTTP-клиент в типизированный эффект Effector с поддержкой отмены.

```ts
import { ofetch } from 'ofetch';
import { createRequestFx, createQuery } from 'effector-refetch';

const getUserFx = createRequestFx<{ id: number }, User>(({ id }, { signal }) =>
  ofetch(`/api/users/${id}`, { signal }),
);
const userQuery = createQuery({ effect: getUserFx, cache: true });
```

`createRequestFx` возвращает `AbortableEffect`, который можно передать в
`createQuery` или `createMutation`. Обработчик получает `AbortSignal`.
Операция прерывает запрос по `cancel`, `reset` и при вытеснении в режиме
`TAKE_LATEST`.

### Нормализация ошибок {#error-normalization}

По умолчанию `createRequestFx` преобразует ошибки в `RequestError`.
Параметр `{ normalizeErrors: true }` даёт тот же результат. Чтобы сохранить
исходное значение, передайте `{ normalizeErrors: false }` вторым аргументом.
Если обработчик выбросит объект, эффект вернёт ошибку с той же ссылкой.

Если флаг равен `false` или может принять это значение, тип ошибки будет
`unknown`. Это касается и флага типа `boolean`, и переменной с аннотацией
`CreateRequestFxOptions`. Если в общих настройках нормализация всегда включена,
сохраните литеральный тип через `const options = { normalizeErrors: true } as const`.

Перед чтением `kind` или `status` проверьте значение через `isRequestError`.
В [примере миграции](/ru/guide/migration#raw-request-errors) показано, как
преобразовать произвольную ошибку в публичную.

### Виды ошибок запроса {#request-error-kinds}

После проверки `isRequestError(error)` поле `error.kind` показывает, на каком этапе
произошёл сбой. Библиотека экспортирует тип `RequestErrorKind` с шестью значениями.

| `kind`    | Когда возникает                                                                                                                   |
| --------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `http`    | HTTP-клиент вернул числовой статус ошибки. Ответ вне диапазона 2xx сохраняет этот вид ошибки, даже если в теле некорректный JSON. |
| `network` | Вызов `fetch` внутри JSON-хелпера завершился ошибкой до получения ответа. Причиной может быть и некорректный URL.                 |
| `timeout` | Истекло время выполнения запроса или ожидания у барьера на сервере.                                                               |
| `parse`   | В успешном ответе ожидался JSON, но тело оказалось пустым или содержало некорректный JSON.                                        |
| `body`    | Не удалось прочитать тело успешного ответа, например из-за обрыва потока.                                                         |
| `request` | Произошёл сбой при подготовке запроса или обработчик `createRequestFx` выбросил ошибку без статуса и известной категории.         |

```ts
import { isHttpError, isRequestError, isTimeoutError } from 'effector-refetch';

function describeFailure(error: unknown) {
  if (isHttpError(error, 404)) return 'Не найдено';
  if (isHttpError(error)) return `HTTP ${error.status}`;
  if (isTimeoutError(error)) return 'Истекло время ожидания';
  if (!isRequestError(error)) return 'Ошибка операции';
  if (error.kind === 'network') return 'Не удалось получить ответ';
  if (error.kind === 'parse') return 'Некорректный JSON';
  return error.message;
}
```

Проверка `isHttpError(error)` сужает тип `status` до `number`. Если передать литерал
`404`, тип сузится до самого значения `404`. Проверка `isTimeoutError(error)` сужает
`kind` и `reason` до `'timeout'`. Если обработчик выбросит строку `'timeout'`,
ошибка получит вид `request`. Чтобы явно обозначить таймаут, выбросите
`new RequestError(message, { reason: 'timeout' })`.

Если исходное исключение доступно, оно сохраняется в `cause`. Сюда же попадает ошибка
разбора тела HTTP-ответа с ошибочным статусом. Если JSON удалось прочитать, он доступен
в `data`. При SSR восстанавливаются вид ошибки и статус. Снимок не содержит `data`
и `cause`, но включает сообщение, поэтому уберите из него конфиденциальные данные.
Для ошибок валидации и отменённых вызовов есть отдельные проверки `isValidationError` и `isAbortError`.

Если чтение поля ошибки HTTP-клиента вызывает исключение, нормализация пропускает
это поле. Например, если прочитать `response.data` не удалось, доступный статус
404 по-прежнему учитывается при решении о повторе. Если поле `message` отсутствует,
недоступно или содержит значение другого типа, сообщение будет `Request failed`.

Для HTTP-ошибок поле `RequestError.retryAfterMs` содержит минимальную паузу из
`Retry-After` в миллисекундах, если заголовок доступен и корректен. При SSR поле
не переносится. См. [правила повторов](/ru/api/operators#retry).

### Error guards

Сужайте payload `$error` / `finished.fail` типизированными guard'ами вместо `instanceof` + кастов:

```ts
import { isRequestError, isHttpError, isTimeoutError, isValidationError } from 'effector-refetch';

isHttpError(error); // RequestError со status
isHttpError(error, 404); // ровно 404
isHttpError(error, (s) => s >= 500); // любой 5xx
isTimeoutError(error); // прерван по `timeout`
isValidationError(error); // провал контракта / validate (сужает к .validationErrors)
isRequestError(error); // любая нормализованная ошибка запроса
```

```ts
import { sample } from 'effector';

// обновить токен на 401
sample({
  clock: api.finished.fail,
  filter: ({ error }) => isHttpError(error, 401),
  target: authBarrier.lock,
});

// понятное сообщение под каждый тип ошибки
const $message = api.$error.map((e) =>
  isHttpError(e, (s) => s >= 500) ? 'Ошибка сервера' : isTimeoutError(e) ? 'Таймаут' : e ? 'Сбой' : null,
);
```

Подробнее — в [рецепте обработки ошибок](/ru/recipes/error-handling#type-guards).

Это просто эффект — внутри работает что угодно: multipart **FormData**-загрузки
([`examples/form-data.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/form-data.ts)),
**GraphQL** (POST `{ query, variables }` — см. [рецепт GraphQL](/ru/recipes/graphql)),
или стриминг ([SSE и WebSocket](/ru/recipes/streaming)).

### Композиция с `attach`

Эффект из `createRequestFx` — **обычный `Effect<Params, Result>`**: пер-рановый
`AbortSignal` попадает в хендлер через синхронный side-канал, а не внутри params. Поэтому
его можно вызывать напрямую (`getUserFx({ id: 1 })` — вне прогона query отмены нет) и
оборачивать в **голый `attach`** — маппинг параметров, инъекция сторов и настоящая отмена
переживают обёртку:

```ts
import { attach, createStore } from 'effector';
import { createRequestFx, createQuery } from 'effector-refetch';

const $userId = createStore('user-123');

const getPostsForUserFx = attach({
  source: { userId: $userId }, // читается fork-корректно per scope
  mapParams: (search: string, { userId }) => ({ search, userId, limit: 20 }),
  effect: getPostsFx, // createRequestFx-эффект — отмена работает и через attach
});

const postsQuery = createQuery({ effect: getPostsForUserFx, cache: true });
```

Когда маппинг нужен одному конкретному query, инлайн-сахар
[`createQuery({ source, mapParams })`](/ru/api/queries#маппинг-параметров-source-mapparams)
делает то же без отдельного эффекта — и считает ключ кэша от **смапленных** params
(при самодельном `attach` кэш видит только публичные params).
Запускаемое демо: [`examples/map-params.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/map-params.ts).

## createJsonQuery

Декларативный эндпоинт поверх глобального `fetch` (без зависимости от HTTP-клиента):

```ts
import { createJsonQuery, zodContract } from 'effector-refetch';

export const getProductsQuery = createJsonQuery({
  request: {
    url: 'https://api/products',
    query: ({ search }: { search: string }) => ({ search, limit: 20 }),
  },
  response: { contract: zodContract(ProductList) },
  concurrency: 'TAKE_LATEST',
  cache: { staleAfter: 30_000 },
});
```

В `request` задайте `url` и при необходимости `method`, `query`, `body` и `headers`.
Запрос поддерживает `barrier`, `debug`, `refetchInterval` и `structuralSharing`.
Через [фабрику](/ru/recipes/defaults#json-factory) можно задать общие настройки и
управлять группой запросов. Политику чтения определяет конструктор, поэтому
для записи используйте [createJsonMutation](#createjsonmutation), даже если явно указываете `POST`.

`mapData` / `validate` тоже работают инлайном (семантика — как у `createQuery`: `mapData`
преобразует провалидированный ответ перед `$data`, `validate` компонуется после контракта):

```ts
const userNameQuery = createJsonQuery<{ id: number }, { user: User }, string>({
  request: { url: ({ id }) => `/api/users/${id}` },
  mapData: ({ result }) => result.user.name,
  validate: ({ result }) => result.user != null || ['пустой пользователь'],
});
```

### Ошибки JSON-операций {#json-operation-errors}

Даже после успешного сетевого вызова запрос или мутация могут завершиться
ошибкой. У эффекта `operation.effect` сохраняется тип ошибки `RequestError`.
К типу ошибки самой операции добавляются ошибки настроенных этапов обработки.
Это относится и к JSON-методам фабрики.

| Настройки                          | Ошибка до `mapError`                              |
| ---------------------------------- | ------------------------------------------------- |
| Только запрос                      | `RequestError`                                    |
| `response.contract` или `validate` | `RequestError \| ValidationError`                 |
| Только `mapData`                   | `RequestError \| MappingError`                    |
| Валидация и `mapData`              | `RequestError \| ValidationError \| MappingError` |

При обновлении добавьте проверку `isRequestError(error)` перед чтением `kind`
или `status`. Для явной аннотации используйте `ErrorOf<typeof query>`.
Если тип конфигурации допускает необязательные этапы обработки, TypeScript
может включить и их ошибки.

```ts
import { createJsonQuery, isRequestError, isValidationError } from 'effector-refetch';

const count = createJsonQuery<void, number>({
  request: { url: '/count' },
  validate: ({ result }) => result >= 0 || ['Некорректный счётчик'],
});

const $message = count.$error.map((error) => {
  if (isRequestError(error)) return error.kind;
  if (isValidationError(error)) return error.validationErrors.join(', ');
  return null;
});
```

`mapError` получает соответствующее объединение типов. Его результат определяет
публичную ошибку в `$error`, `finished.fail` и `ErrorOf`. Асинхронные эффекты
также могут вернуть `AbortError` при отмене вызова. Фильтр повторов, функция
`fallback` и поле `originalError` события `finished.recovered` получают исходную
ошибку до вызова `mapError` и `mapData`. При исключении в `mapData` повторы
и подстановка запасных данных пропускаются.

### Форматы ответа

Для запроса или мутации задайте `response.format`. Для отдельного эффекта передайте
`format` во втором аргументе. Библиотека читает успешный ответ в выбранном формате
до проверки контракта, `validate` и `mapData`. Заголовок `Content-Type` на выбор
формата не влияет.

| `ResponseFormat`      | Результат чтения | Пустое тело при HTTP 200 |
| --------------------- | ---------------- | ------------------------ |
| `json` (по умолчанию) | Тип JSON-ответа  | Ошибка разбора           |
| `text`                | `string`         | `''`                     |
| `blob`                | `Blob`           | Файл размером 0 байт     |
| `arrayBuffer`         | `ArrayBuffer`    | Буфер нулевой длины      |

При HTTP 204 и 205 любой формат возвращает `null`. Для текста и бинарных данных
TypeScript автоматически добавляет `null` в тип результата. При явном указании типа
для этих форматов включите в него `null`, например `createJsonQuery<number, string | null>`.

```ts
import { createJsonQuery, createJsonMutation, createJsonRequestFx } from 'effector-refetch';

const notes = createJsonQuery({
  request: { url: '/release-notes' },
  response: { format: 'text' },
  mapData: ({ result }) => result?.trim() ?? '',
});

const invoice = createJsonMutation({
  request: { url: '/invoices', body: (orderId: number) => ({ orderId }) },
  response: { format: 'blob' },
});

const downloadFx = createJsonRequestFx({ url: '/export' }, { format: 'arrayBuffer' });
```

Мутация `invoice` по-прежнему отправляет JSON. При HTTP-ошибке библиотека для всех
форматов пытается прочитать JSON в `RequestError.data`. Статус сохраняется, даже
если разбор тела завершился ошибкой.

Храните бинарные данные в памяти. Если нужно передать их через SSR или записать
в JSON-хранилище, предварительно преобразуйте их в совместимый с JSON вид.
При прямой сериализации `Blob` и `ArrayBuffer` в JSON байты теряются.

### Sourced-поля (реактивные, fork-корректные)

Любое поле запроса можно читать из `Store` — удобно для токена авторизации или base URL, которые
лежат в состоянии. Это разводится через `attach`, поэтому каждый `fork`/SSR-scope использует своё
значение:

```ts
const userQuery = createJsonQuery<{ id: number }>({
  request: {
    // комбинируем стор с параметрами через { source, fn }
    url: { source: $apiBase, fn: (base, { id }) => `${base}/users/${id}` },
    // или передаём Store напрямую
    headers: { source: $token, fn: (token) => ({ authorization: `Bearer ${token}` }) },
  },
});
```

Поле — это `(params) => T`, `Store<T>` или `{ source: Store, fn: (value, params) => T }`.
Сторы резолвятся на момент запроса в рамках scope — без глобального мутабельного клиента.

## createJsonMutation

Зеркало `createJsonQuery` для записей: та же форма `request` (включая sourced-поля), по умолчанию
`POST`, возвращает `Mutation` (без cache / refresh / stale).

[Фабричная мутация](/ru/recipes/defaults#json-factory) наследует только `barrier`,
`debug` и `concurrency`. Эти опции также доступны при прямом вызове `createJsonMutation`.

```ts
import { createJsonMutation, HTTP_METHODS, invalidate } from 'effector-refetch';

const createUser = createJsonMutation<NewUser, User>({
  request: { url: 'https://api/users', body: (u) => u }, // метод по умолчанию POST
});

const deleteUser = createJsonMutation<number, null>({
  request: { url: (id) => `https://api/users/${id}`, method: HTTP_METHODS.DELETE },
});

invalidate({ on: createUser, refetch: usersQuery }); // рефетч списка при успехе
createUser.mutate({ name: 'Ada' });
```

### Пустые ответы и повторные запросы

При HTTP-статусе `204` или `205` функции `createJsonRequestFx`, `createJsonQuery` и
`createJsonMutation` возвращают `null` без чтения тела ответа. Если сервер всегда
отвечает без тела, укажите тип ответа `null`, как в примере с `deleteUser` выше.
Если сервер может вернуть и пользователя, укажите `User | null`. Это значение получают
контракт, `validate` и `mapData`. По `$status` можно отличить успешный пустой ответ
от начального состояния.

Пустой или некорректный JSON при статусе `200` приводит к `RequestError` с
`reason === 'parse'`. При сбое чтения тела ответа будет `reason === 'body'`.
В обоих случаях исходное исключение доступно в `cause`, а повторы прекращаются.
При HTTP-ошибке код ответа сохраняется, даже если в теле некорректный JSON.

Если после успешного `POST`, `PUT`, `PATCH` или `DELETE` контракт или `validate`
отклонит ответ, библиотека не повторит запись. При сетевом сбое до получения ответа
по-прежнему действуют настройки `retry`. Для записей с повторами используйте ключи
идемпотентности.

## createJsonRequestFx

Переиспользуемый кирпичик за обоими: декларативный request-**эффект** (та же форма `request`,
sourced-поля, abort-aware, нормализованный `RequestError`), который можно передать куда угодно,
где ждут эффект — `createQuery` / `createMutation` / `createInfiniteQuery` / `connectQuery` —
вместо ручного `createRequestFx`.

```ts
import { createJsonRequestFx, createInfiniteQuery } from 'effector-refetch';

const fetchPageFx = createJsonRequestFx<{ params: { tag: string }; pageParam: number }, Page>({
  url: ({ params, pageParam }) => `/api/feed?tag=${params.tag}&cursor=${pageParam}`,
});

const feed = createInfiniteQuery({
  effect: fetchPageFx,
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.nextCursor,
});
```

## Валидация (контракты)

Если контракт или `validate` отклоняет ответ, возникает `ValidationError`. Повтор чтения при ошибке валидации нужно явно разрешить через `retry.filter`. Для JSON-записи после успешного HTTP-ответа повторы прекращаются.

```ts
import {
  createQuery,
  zodContract,
  standardSchemaContract,
  runtypesContract,
  ioTsContract,
  createContract,
} from 'effector-refetch';

createQuery({ effect: getUserFx, contract: zodContract(UserSchema) }); // zod
createQuery({ effect: getUserFx, contract: standardSchemaContract(UserSchema) }); // valibot / zod 3.24+ / arktype
createQuery({ effect: getUserFx, contract: runtypesContract(User) }); // runtypes
createQuery({ effect: getUserFx, contract: ioTsContract(User) }); // io-ts codec
createQuery({ effect: getUserFx, contract: createContract({ isData: isUser }) }); // вручную / любая либа
createQuery({ effect: getPriceFx, validate: ({ result }) => result >= 0 || ['отрицательная цена'] });
```

Контракты **структурные** — сами библиотеки схем не импортируются, вы передаёте свою
схему/валидатор. При провале `$error` — это `ValidationError` с `.validationErrors`.

### Разбор и преобразование ответа

В `createContract({ parse })` можно вернуть типизированное значение или промис.
Сначала выполняется `parse`, затем `validate` и `mapData`. Первая ошибка останавливает
обработку. Для запросов и мутаций с `effect` или `handler` задайте `contract` на верхнем
уровне. Для HTTP-хелперов используйте `response.contract`.

```ts
import { createContract, createJsonQuery } from 'effector-refetch';

const count = createContract({
  parse(raw) {
    if (typeof raw !== 'string' || raw.trim() === '') throw new Error('Expected a count');
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) throw new Error('Expected an integer');
    return value;
  },
});

const stock = createJsonQuery({
  request: { url: '/stock' },
  response: { format: 'text', contract: count },
  validate: ({ result }) => result >= 0 || ['Negative stock'],
  mapData: ({ result }) => ({ available: result > 0, count: result }),
});
```

Если сервер вернул `"42"`, эффект отдаст строку, `validate` получит число `42`,
а `stock.startAsync()` вернёт `{ available: true, count: 42 }`. Без `mapData`
результатом станет значение из парсера.

- **Асинхронный разбор.** Используйте `async parse(raw, { signal })`. Пока парсер работает,
  запрос остаётся в состоянии ожидания и сохраняет место в очереди. Сетевой вызов уже
  завершён. При отмене, сбросе или вытеснении запроса библиотека отбросит результат,
  даже если парсер игнорирует сигнал. Передайте сигнал внутрь операции, чтобы прервать её.
- **Ошибки.** Бросьте исключение или отклоните промис. В `ValidationError` доступны
  сообщения `validationErrors`, отклонённое значение `value` и исходная причина `cause`,
  если она известна. Если при чтении или преобразовании исключения возникает ещё одна
  ошибка, операция завершается с сообщением `Response validation failed` и сохраняет
  исходную причину. Пустой результат обозначайте через `null`. Возврат `undefined`
  считается ошибкой валидации.
- **Кэш и резервное значение.** В кэше и в `query.cache.read/write` используется исходный
  результат эффекта. При чтении из кэша парсер заново разбирает исходное значение.
  Если разбор не удался, запись считается отсутствующей. Значение `fallback` тоже
  проходит через парсер перед `mapData`.
- **Переход на новую версию.** Адаптеры Zod, Standard Schema, runtypes, io-ts, superstruct
  и typed-contracts теперь используют результат схемы. Уберите дублирующие преобразования
  из `mapData`. Zod и Standard Schema поддерживают асинхронные схемы. Старый контракт
  `{ isData, getErrorMessages }` сохраняет исходный ответ.

::: tip @withease/contracts — без адаптера

[`@withease/contracts`](https://withease.effector.dev/contracts/) отдаёт объекты ровно той формы
`{ isData, getErrorMessages }`, что ожидает опция `contract`, — поэтому его комбинаторы передаются
**напрямую**, без обёртки:

```ts
import { obj, str, num, arr } from '@withease/contracts';

createQuery({ effect: getUserFx, contract: obj({ id: num, name: str, tags: arr(str) }) });
```

:::

::: tip Любая другая библиотека
`superstructContract(UserStruct)` и `typedContract(isUser)` — тоже именованные адаптеры (все
пять адаптеров farfetched покрыты). Остальное — в одну строку через `createContract`, например
ручной guard:

```ts
createContract({ isData: (raw) => isUserLike(raw) });
```

`standardSchemaContract` уже покрывает любую [Standard Schema](https://standardschema.dev) либу
(valibot, arktype, zod ≥3.24).
:::
