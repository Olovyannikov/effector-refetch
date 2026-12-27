# Миграция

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

```ts
import { createBarrier, applyBarrier, timeout as limit } from 'effector-refetch';
import { query, $unauthorized } from './model';

const auth = createBarrier({ active: $unauthorized });
applyBarrier(query, auth);
limit(query, 5000);
```

Стор `$unauthorized` блокирует запросы, пока в нём `true`. Заменять `active` на
`perform` не нужно. Если длительность задана переменной, кодмод оставляет
`limit(query, after)` на месте, чтобы сохранить порядок инициализации.

Проверьте комментарии `TODO(effector-refetch-codemod)`. Дополнительные поля,
распаковка объекта и передача всего объекта опций через переменную требуют
ручной проверки. Строки времени вроде `'5min'` переведите в миллисекунды.
После миграции запустите форматтер и проверку типов.

### Обновление с 0.27.x {#engine-access}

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

## С farfetched

Модель близка, поэтому большая часть кода переносится напрямую. Главный сдвиг: **приносите
свой эффект**, а inline-опции доступны наравне с операторами.

| farfetched                             | effector-refetch                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `createQuery({ handler })`             | `createQuery({ effect })` (или `{ handler }`)                                                     |
| `createJsonQuery({ ... })`             | `createJsonQuery({ request, response })`                                                          |
| `createJsonMutation({ ... })`          | `createJsonMutation({ request, response })`                                                       |
| `retry(query, { times, delay })`       | `retry(query, …)` **или** inline `createQuery({ retry })`                                         |
| `cache(query, { ... })`                | `cache(query, …)` **или** inline `createQuery({ cache })`                                         |
| `concurrency(query, { strategy })`     | `concurrency(query, …)` **или** inline `createQuery({ concurrency })`                             |
| `timeout(query, { after })`            | `timeout(query, ms)` **или** inline `createQuery({ timeout })`                                    |
| `keepFresh(query, { triggers })`       | `keepFresh(query, { source, triggers })`                                                          |
| `connectQuery({ source, fn, target })` | идентично                                                                                         |
| `createMutation`                       | `createMutation` (+ алиас `mutate`)                                                               |
| `createBarrier` / `applyBarrier`       | `createBarrier` / `applyBarrier` (или inline `createQuery({ barrier })`)                          |
| `@farfetched/atomic-router`            | `attachToRoute({ route, query })` (структурно)                                                    |
| потребители / источники `@@trigger`    | каждый query/mutation реализует `@@trigger`; `keepFresh` его потребляет                           |
| контракты                              | `zodContract` / `runtypesContract` / `ioTsContract` / `standardSchemaContract` / `createContract` |
| `finished.{success,failure,skip}`      | те же имена (`success`/`failure` — алиасы `done`/`fail`; `skip` — на гейте `enabled`)             |
| `$data / $error / $status / $pending`  | те же имена                                                                                       |

Заметные отличия:

- Query оборачивает **реальный эффект** (`query.effect`), видимый в devtools.
- Отмена реальная для эффектов из `createRequestFx` (AbortSignal), а не только discard.
- Настройки `concurrency.strategy`, `retry.times`, `cache.staleAfter`, `timeout` и `debounce` принимают стор как при создании запроса, так и в [операторах](/ru/api/operators#настройки-в-скоупе). Опция `enabled` также принимает стор. В `createJsonQuery` и `createJsonMutation` можно передать стор для `url`, `query`, `body` и `headers`.
- `useUnit(query)` работает напрямую в React и Vue через `@@unitShape`.

Чего пока нет (в сравнении с farfetched): полная sourced-поверхность на _каждом_ поле (мы делаем
sourced поля декларативного HTTP + выборочный конфиг) и именно адаптеры superstruct / typed-contracts.
См. [roadmap](https://github.com/Olovyannikov/effector-refetch/blob/main/ROADMAP.md).

## Внутри 0.x

До 1.0 API ещё может меняться между минорными версиями; ломающие изменения отмечаются в
changelog. Из заметного:

- Адаптеры web-storage теперь принимают **объект опций**: `localStorageCache({ version, maxAge })` (раньше — строку-префикс).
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
