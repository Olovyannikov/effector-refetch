# Миграция

Если вы уже используете библиотеку, начните с [инструкции по обновлению с 0.27.x](#engine-access).

## Кодмод (автоматически)

Кодмод берёт на себя механическую часть — переписывает импорты и сворачивает standalone-операторы
в inline-конфиг `createQuery`:

```bash
npx effector-refetch-codemod "src/**/*.{ts,tsx}"
npx effector-refetch-codemod "src/**/*.ts" --dry   # только предпросмотр
```

Кодмод меняет импорты с `@farfetched/core` на `effector-refetch`. Для локального
запроса он может перенести `retry`, `cache`, `concurrency` и числовой `timeout` в конфигурацию
фабрики. Алиас сохраняется, пока на него есть ссылки.

Версия кодмода из репозитория переносит литералы и встроенные функции.
Чтение переменных и свойств, распаковка объектов и вызовы функций остаются на месте.
В этом примере перенос `times` в `createQuery` привёл бы к чтению переменной до
её инициализации. Кодмод сохраняет порядок обоих вызовов `retry`, поэтому
итоговый лимит повторных попыток равен трём.

```ts
import { createQuery, retry } from 'effector-refetch';

const query = createQuery({ handler: (id: number) => id });
const times = 2;
retry(query, { times });
retry(query, { times: 3 });
```

### Форматы ответа и контракты {#response-contracts}

В JSON-запросах и мутациях кодмод из репозитория сохраняет
[`response.format`](/ru/api/http#форматы-ответа) и `response.contract` рядом.
Существующие предикаты `isData` продолжают проверять декодированное значение.
Для преобразования данных в контракте используйте `parse`. В примере показан
результат переноса `validate` и `mapData` на верхний уровень.

```ts
import { createContract, createJsonQuery } from 'effector-refetch';

const contract = createContract<number>({ isData: (raw) => typeof raw === 'number' });
export const count = createJsonQuery({
  request: { url: '/count' },
  response: { format: 'json', contract },
  validate: ({ result }) => result > 0,
  mapData: ({ result }) => result.toFixed(),
});
```

Если кодмод пометил формат комментарием TODO, проверьте его написание.
Поддерживаются `json`, `text`, `blob` и `arrayBuffer`. Для форматов из переменных
и вызовов функций запустите проверку типов. Если один обработчик задан на обоих
уровнях, кодмод оставляет обе версии для ручного выбора.

### Барьеры и таймауты

Эти исправления доступны в репозитории. До следующего выпуска кодмода запускайте
`node codemod/bin.mjs "src/**/*.ts" --dry` из корня репозитория, указав путь к своим файлам.

Если `query` импортирован из другого модуля, вызовы остаются на месте.
Например, для `timeout as limit` и `applyBarrier` результат выглядит так.

Ниже модуль `migration-operators.ts` для [примера со счётчиком](#recovery).

<<< @/../examples/migration-operators.ts

Стор `$unauthorized` блокирует запросы, пока в нём `true`. Заменять `active` на
`perform` не нужно. Если длительность задана переменной, кодмод оставляет
`limit(query, after)` на месте, чтобы сохранить порядок инициализации.

Проверьте комментарии `TODO(effector-refetch-codemod)`. Дополнительные поля,
распаковка объекта и передача всего объекта опций через переменную требуют
ручной проверки. Строки времени вроде `'5min'` переведите в миллисекунды.
После миграции запустите форматтер и проверку типов.

## Обновление с 0.27.x {#engine-access}

Кодмод поможет заменить устаревшие методы. Перед развёртыванием новой версии
отдельно проверьте повторы, подписки на запасные данные и сохранённое состояние.

### Замените внутренние методы настройки

Запускайте CLI из репозитория сразу для файлов с моделями и кода, который их использует.
Так кодмод сможет найти объявления импортированных операций. В запросах и мутациях,
включая JSON, он заменяет `__.effect` и `__.inspect` на `effect` и `inspect`.
В обычных запросах он также переносит `__.setData` и `__.updateData` на
[публичные события](/ru/api/queries#scoped-writes). Ссылки ведут на те же события,
в том числе в `target` у `sample`.

Так выглядит результат для `user.__.setTimeout(500)`, вызова `user.__.setRetry(…)`
с явно заданным `suppress: false` и ссылки на `user.__.setData`.

```ts
import { createQuery } from 'effector-refetch';
import * as refetch from 'effector-refetch';

const user = createQuery({ handler: (id: number) => ({ id }) });
refetch.timeout(user, 500);
refetch.retry(user, {
  times: 2,
  delay: () => 0,
  filter: () => true,
  suppressIntermediateErrors: false,
});
export const write = user.setData;
```

Кодмод также заменяет отдельные вызовы `setDebounce`, `setStrategy`, `setLaneKey`
и `setBarrier` публичными операторами. Каждый вызов остаётся на своём месте.
В запросах `setCache(null)` превращается в `cache(query, false)`, а
`setFallback(null)` — в `fallback(query, null)`.

Перед удалением старых вызовов проверьте комментарии TODO. Перенесите настройки кэша
и восстановления после ошибки в публичные операторы, а проверку данных — в опцию
`validate` запроса. Проверьте конфигурации повторов в переменных, ссылки на сеттеры
и места, где используется результат их вызова. Старые сеттеры возвращали `void`,
операторы возвращают саму операцию. Поищите оставшиеся обращения к `.__` в обёртках,
при динамическом доступе и в файлах вне шаблона поиска. У бесконечных запросов
отдельный API. Запустите проверку типов для запросов с `initialData`, поскольку
публичные события записи учитывают точный тип данных стора.

### Проверьте повторы и обработку ответа

- **Чтение.** Число повторов относится к временным сбоям. Если при чтении нужно
  повторить запрос после ошибки контракта или `validate`, задайте `retry.filter`.
  Свой фильтр заменяет стандартный. Учтите в нём нужные HTTP-статусы и сетевые ошибки.
- **Запись.** Мутации больше не наследуют повторы от `createQueryFactory` и
  `$queryDefaults`. Задайте `retry` отдельно для каждой мутации, которую безопасно
  повторять. В одном списке целей оставьте только один из двух вызовов,
  `mutation.start` или `mutation.mutate`. Каждый вызов запускает отдельную операцию.
- **JSON.** Для HTTP 204 и 205 добавьте `null` в тип ответа и контракт.
  Если после успешного ответа не удалось прочитать тело или разобрать JSON,
  повторы прекращаются. То же происходит при ошибке валидации после успешной
  записи через JSON. Адаптеры схем теперь возвращают преобразованные значения.
  Уберите повторное преобразование из `mapData` или сохраните исходное значение
  с помощью контракта `isData`.

### Обработайте запасные данные отдельно {#recovery}

Нулевой счётчик непрочитанных писем может означать, что писем нет или что
счётчик недоступен. Подпишитесь на `finished.done` для подтверждённых результатов
и на `finished.recovered` для запасных. При подстановке запасного значения
`startAsync` по-прежнему завершается успешно, а `$status` становится `'done'`.
При этом событие `finished.success` больше не срабатывает, а `connectQuery`
не запускает зависимый запрос. В `finished.finally` обработайте статус `'recovered'`.
В `fallback` передайте данные в формате исходного ответа. К ним по-прежнему
применяются контракт, валидация и `mapData`.

Сохраните пример в `migration-model.ts`. При запуске приложения один раз
подключите [модуль с барьером](#барьеры-и-таимауты), чтобы первый запрос дождался
авторизации. Если сервер вернёт `-1`, валидация завершится ошибкой без повтора
даже при `retry: 1`. Интерфейс сможет показать `0` с признаком `$recovered`.
Следующий корректный ответ сбросит этот признак.

<<< @/../examples/migration-model.ts

Замените приведение `as ValidationError` на проверку `isValidationError(error)`
перед чтением `validationErrors`. В примере проверяется исходная ошибка. Если
используете `mapError`, проверьте ошибку до преобразования в публичный тип.
Исключения из `mapParams` и `mapData` теперь обёрнуты в `MappingError`.
После проверки `isMappingError(error)` доступны `stage` и `cause`.

В [операциях с типизированным эффектом](/ru/api/queries#effect-errors)
проверяйте `isTimeoutError(error)` перед чтением прикладных полей, даже если
в конструкторе нет `timeout`. Его можно задать позже в скоупе. Если указываете
типы параметров `retry.filter` или `fallback` вручную, учтите `TimeoutError`,
а при проверке ответа ещё и `ValidationError`. Тип ошибки самого эффекта сохраняется.

```ts
import { createEffect } from 'effector';
import { createQuery, isTimeoutError, type ErrorOf } from 'effector-refetch';

type DomainError = { code: string };
const loadFx = createEffect<void, number, DomainError>(async () => 42);
const count = createQuery({
  effect: loadFx,
  mapError: ({ error }) => (isTimeoutError(error) ? 'expired' : error.code),
});

type DisplayError = ErrorOf<typeof count>; // string
```

Перед чтением `kind` или `status` сузьте [тип ошибки JSON-операции](/ru/api/http#json-operation-errors) через `isRequestError(error)`.

### Обработайте ошибки без нормализации {#raw-request-errors}

Если вы отключили [нормализацию ошибок](/ru/api/http#error-normalization) или
задаёте флаг во время выполнения, тип ошибки эффекта теперь `unknown`.
Это относится и к ошибке на входе `retry.filter`, `fallback` и `mapError`.
В примере эффект сохраняет исходное исключение, а запрос возвращает строку ошибки.

```ts
import { createQuery, createRequestFx, isRequestError } from 'effector-refetch';

const loadFx = createRequestFx(
  async (id: number, { signal }) => {
    const response = await fetch(`/profiles/${id}`, { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.text();
  },
  { normalizeErrors: false },
);

const profile = createQuery({
  effect: loadFx,
  mapError: ({ error }) => {
    if (isRequestError(error)) return error.kind;
    return error instanceof Error ? error.message : 'Unknown failure';
  },
});
```

### Обновите ожидаемое состояние в тестах

Если тест собирает полный объект `QueryState` вручную, добавьте эти поля
в начальное состояние. В следующих состояниях `dataParams` и `errorParams`
содержат параметры, которые привели к текущим данным и ошибке. `params`
используется для повторного запуска. Пока вызов ждёт барьер, он уже входит
в `inFlight`, а `fetching` остаётся равным `false`.

```ts
import type { QueryState } from 'effector-refetch';

type State = QueryState<number, string, Error>;
const initialFields = {
  dataParams: null,
  errorParams: null,
  inFlight: 0,
  fetching: false,
  recovered: false,
} satisfies Pick<State, 'dataParams' | 'errorParams' | 'inFlight' | 'fetching' | 'recovered'>;
```

### Проверьте кэш, SSR и интерфейс

- Для гидратации между сборками задайте каждой операции уникальное стабильное
  `name`. На сервере и клиенте имена должны совпадать. При обновлении исключите
  старые снимки из гидратации и смените префикс постоянного кэша. Чтобы
  совместимые запросы использовали общие записи, задайте им одинаковые
  адаптер и `cache.namespace`.
- В каждом серверном скоупе задайте для `$queryServer` значение `true`, чтобы отключить
  поллинг. Для переноса записей автоматического кэша дополнительно укажите
  `cache: { serialize: true }`.
- После `setData` или `updateData` следующее чтение изменённого ключа может
  снова вызвать запрос. Остальные затронутые ключи инвалидируйте явно.
- По умолчанию `refetchAll` использует свежие курсоры и отбрасывает оставшиеся
  страницы, если курсор исчез. Для фиксированных смещений задайте
  `refetchPageParams: 'stored'`, чтобы повторно использовать прежние параметры страниц.
- `useSuspenseQuery` планирует автоматический запуск в микрозадаче. В тестах
  дождитесь начала запроса перед его завершением или отменой. Соседние компоненты
  с разными параметрами могут загружать данные параллельно. При обновлении того же
  ключа компонент продолжает показывать успешный результат. Если раньше индикатором
  фоновой загрузки служил `fallback`, используйте `query.$isRefetching` для индикации
  обновления всего запроса.

### Проверьте существующие вызовы

- В запросах и мутациях замените `__.effect` на `effect`, а `__.inspect` на `inspect`.
  Старые пути помечены как устаревшие и пока ссылаются на те же объекты.
- В обычных запросах замените `query.__.setData` и `query.__.updateData` на
  [`query.setData` и `query.updateData`](/ru/api/queries#scoped-writes).
  Если `initialData` исключает `null`, укажите `typeof query` или точный тип
  данных в пятом параметре `Query`. Тип с `null` разрешил бы небезопасную запись.
- Закрытый барьер теперь задерживает вызов `mapParams`, чтение кеша и `prefetch`.
  Для работы без сети разрешите чтение через `createNetworkBarrier({ allowOfflineCache: true })`.
  Для авторизованных запросов [включите аккаунт в ключ кеша](/ru/recipes/auth-barrier#кеш-для-разных-аккаунтов).
- Для `startAsync` и `mutateAsync` замените разбор текста ошибки на
  [`isAbortError(error)` и `error.reason`](/ru/api/queries#async-abort).
  Если вы указываете тип эффекта явно, используйте `Effect<Params, Data, E | AbortError>`,
  где `E` — тип ошибки операции. Также можно оставить вывод типа TypeScript.
- При включённом кэше одновременные вызовы `start` и `startAsync` по умолчанию
  [объединяются](/ru/api/queries#sharing-reads). Чтобы сохранить прежнее поведение,
  замените `cache: true` на `cache: { dedupe: false }` или передайте
  `{ dedupe: false }` в `cache(query, …)`. Явные настройки `true` и `false` работают как раньше.

## С farfetched

Модель близка, поэтому большая часть кода переносится напрямую. Главный сдвиг: **приносите
свой эффект**, а inline-опции доступны наравне с операторами.

| farfetched                             | effector-refetch                                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `createQuery({ handler })`             | `createQuery({ effect })` (или `{ handler }`)                                                                                               |
| `createJsonQuery({ ... })`             | `createJsonQuery({ request, response })`                                                                                                    |
| `createJsonMutation({ ... })`          | `createJsonMutation({ request, response })`                                                                                                 |
| `retry(query, { times, delay })`       | `retry(query, …)` **или** inline `createQuery({ retry })`                                                                                   |
| `cache(query, { ... })`                | `cache(query, …)` **или** inline `createQuery({ cache })`                                                                                   |
| `concurrency(query, { strategy })`     | `concurrency(query, …)` **или** inline `createQuery({ concurrency })`                                                                       |
| `timeout(query, { after })`            | `timeout(query, ms)` **или** inline `createQuery({ timeout })`                                                                              |
| `keepFresh(query, { triggers })`       | `keepFresh(query, { source, triggers })`                                                                                                    |
| `connectQuery({ source, fn, target })` | идентично                                                                                                                                   |
| `createMutation`                       | `createMutation` (+ алиас `mutate`)                                                                                                         |
| `createBarrier` / `applyBarrier`       | `createBarrier` / `applyBarrier` (или inline `createQuery({ barrier })`)                                                                    |
| `@farfetched/atomic-router`            | `attachToRoute({ route, query })` (структурно)                                                                                              |
| потребители / источники `@@trigger`    | каждый query/mutation реализует `@@trigger`; `keepFresh` его потребляет                                                                     |
| контракты                              | `zodContract` / `runtypesContract` / `ioTsContract` / `superstructContract` / `typedContract` / `standardSchemaContract` / `createContract` |
| `finished.{success,failure,skip}`      | те же имена (`success`/`failure` — алиасы `done`/`fail`; `skip` — на гейте `enabled`)                                                       |
| `$data / $error / $status / $pending`  | те же имена                                                                                                                                 |

Заметные отличия:

- Query оборачивает **реальный эффект** (`query.effect`), видимый в devtools.
- Отмена реальная для эффектов из `createRequestFx` (AbortSignal), а не только discard.
- Настройки `concurrency.strategy`, `retry.times`, `cache.staleAfter`, `timeout` и `debounce` принимают стор как при создании запроса, так и в [операторах](/ru/api/operators#настройки-в-скоупе). Опция `enabled` также принимает стор. В `createJsonQuery` и `createJsonMutation` можно передать стор для `url`, `query`, `body` и `headers`.
- `useUnit(query)` работает напрямую в React и Vue через `@@unitShape`.

Чего пока нет (в сравнении с farfetched): полная sourced-поверхность на _каждом_ поле (мы делаем
sourced поля декларативного HTTP + выборочный конфиг).
См. [roadmap](https://github.com/Olovyannikov/effector-refetch/blob/main/ROADMAP.md).

## Внутри 0.x

До 1.0 API ещё может меняться между минорными версиями; ломающие изменения отмечаются в
changelog. Из заметного:

- Адаптеры web-storage теперь принимают **объект опций**: `localStorageCache({ version, maxAge })` (раньше — строку-префикс).
