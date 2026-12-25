# Операторы

Операторы `concurrency`, `retry`, `timeout`, `debounce` и `applyBarrier` работают с запросами и мутациями.
Операторы `cache`, `fallback` и `keepFresh` предназначены только для запросов.
Каждый оператор возвращает исходный объект, поэтому после `applyBarrier(saveMutation, auth)` можно вызывать `.mutate(payload)`.

```ts
import {
  concurrency,
  retry,
  cache,
  timeout,
  debounce,
  fallback,
  keepFresh,
  applyBarrier,
  createQuery,
  setQueryData,
} from 'effector-refetch';
```

## Переход с внутренних сеттеров

Если вы вызывали `query.__.setRetry(...)` или другие сеттеры конфигурации, замените их вызовами из таблицы.
Эти методы удалены из запросов и мутаций. Настраивайте каждую операцию при инициализации модели, до вызова `fork`.

| Прежний метод в `__`        | Чем заменить                                                                      |
| --------------------------- | --------------------------------------------------------------------------------- |
| `setStrategy`, `setLaneKey` | `concurrency(op, { strategy, key })`                                              |
| `setRetry`                  | `retry(op, { times, delay, filter, suppressIntermediateErrors })`                 |
| `setTimeout`, `setDebounce` | `timeout(op, ms)`, `debounce(op, ms)`                                             |
| `setBarrier`                | `applyBarrier(op, barrier)` или `applyBarrier(op, null)`, чтобы снять барьер      |
| `setCache`                  | `cache(query, options)` или `cache(query, false)`, чтобы отключить кеш            |
| `setFallback`               | `fallback(query, value)` или `fallback(query, null)`, чтобы отключить подстановку |
| `setValidate`               | Передайте `validate` или `contract` в `createQuery`                               |

## Настройки в скоупе

Операторы и опции при создании запроса читают стор в текущем скоупе.
В примере запрос выполнится три раза в заданном скоупе и один раз в скоупе без переопределений.

```ts
import { allSettled, createEffect, createStore, fork } from 'effector';
import { createQuery, retry } from 'effector-refetch';

const $times = createStore(0);
const load = createQuery({
  effect: createEffect(async (): Promise<string> => {
    throw new Error('Offline');
  }),
});
retry(load, { times: $times });

const scope = fork({ values: [[$times, 2]] });
await allSettled(load.start, { scope });
```

Движок читает `concurrency.strategy` и `timeout` при приёме запроса, `debounce` перед
запуском эффекта, `retry.times` при каждой ошибке и `cache.staleAfter` при проверке
свежести записи. Изменение стора само по себе не запускает запрос и не меняет уже запущенный таймер.

Раньше отдельные операторы фиксировали числовые настройки при создании модели.
Если нужно сохранить такое поведение, передайте число, например `timeout(load, 5000)`.

## `concurrency`

Поведение пересекающихся прогонов: `TAKE_LATEST` (по умолчанию), `TAKE_FIRST`, `TAKE_EVERY`, `QUEUE`.

```ts
concurrency(searchQuery, { strategy: 'TAKE_LATEST' }); // новый прогон отменяет предыдущий
concurrency(saveMutation, { strategy: 'QUEUE' }); // записи идут строго по очереди
```

`QUEUE` сериализует прогоны: следующий стартует только после завершения предыдущего,
ошибки цепочку не рвут, а `cancel`/`reset` смывают ожидающих (они абортятся как
`'cancelled'`). В сочетании с ключом полосы сериализация действует внутри полосы.

Добавьте **ключ полосы** (lane), чтобы прогоны конкурировали только с прогонами того же
ключа — обновление одной строки таблицы больше не отменяет соседние:

```ts
concurrency(rowQuery, { strategy: 'TAKE_LATEST', key: ({ rowId }) => String(rowId) });
```

Вытеснение (`TAKE_LATEST`) и отбрасывание при занятости (`TAKE_FIRST`) действуют **внутри
полосы**; `cancel` / `reset` по-прежнему затрагивают все полосы. `$data` у query остаётся
один — полосы разделяют отмену, а не данные (последний завершившийся прогон записывает
стор; данные по ключу храните в кэшируемом query с ключом из params).

Попробуйте вживую — три слота покедекса поверх настоящего PokeAPI, каждый слот — полоса:

<LanesDemo>
<template #code>

```ts
import { createQuery, createRequestFx } from 'effector-refetch';

const fetchPokemonFx = createRequestFx(async ({ slot, id }: { slot: number; id: number }, { signal }) => {
  const res = await fetch(`https://pokeapi.co/api/v2/pokemon/${id}`, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return { slot, id, name: data.name, sprite: data.sprites.front_default };
});

const pokedexQuery = createQuery({
  effect: fetchPokemonFx,
  // полоса на слот: обновление слота 2 не прерывает запрос слота 1
  concurrency: { strategy: 'TAKE_LATEST', key: ({ slot }) => String(slot) },
});

pokedexQuery.aborted.watch(({ params, reason }) => {
  // reason: 'superseded' | 'cancelled' | 'take-first-busy' | 'disabled'
  console.log(`слот ${params.slot} отброшен: ${reason}`);
});

pokedexQuery.start({ slot: 1, id: 25 }); // pikachu
pokedexQuery.start({ slot: 2, id: 1 }); //  bulbasaur — слот 1 не тронут
pokedexQuery.start({ slot: 2, id: 4 }); //  charmander — вытесняет ТОЛЬКО bulbasaur
```

</template>
</LanesDemo>

Запускаемый скрипт: [`examples/concurrency-lanes.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/concurrency-lanes.ts).

## `retry`

Повторы выключены по умолчанию. `retry(query, 3)` разрешает до трёх дополнительных вызовов эффекта.
Для мутаций задайте `retry` отдельно на каждой операции, которую безопасно повторить.
Настройки фабрики и `$queryDefaults.retry` действуют только на запросы.

При заданном числе повторов библиотека повторяет запросы при сетевых ошибках, таймаутах,
обычных ошибках эффекта и HTTP-статусах 408, 429, 500, 502, 503 и 504 в `RequestError`.
Свой `filter` заменяет это правило. Он может разрешить другой HTTP-статус или повтор чтения
после `ValidationError`. Ошибки разбора JSON и чтения тела успешного ответа, а также
ошибки валидации после успешной JSON-записи завершают операцию при любом фильтре.

```ts
import { exponentialDelay } from 'effector-refetch';

retry(userQuery, { times: 3, delay: exponentialDelay(200) });
```

Если сервер прислал [`Retry-After`](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3)
в секундах или в виде HTTP-даты, библиотека выбирает большую из двух пауз — `delay` и
`error.retryAfterMs`. Например, при `delay: 500` и `Retry-After: 2` следующая попытка
начнётся через две секунды. Заголовок сам по себе не включает повторы.
Некорректное значение игнорируется. Если пауза превышает 2 147 483 647 мс,
операция завершается с исходной ошибкой. Во время паузы `cancel` отменяет повтор,
а `QUEUE` сохраняет порядок. По умолчанию `suppressIntermediateErrors` скрывает
промежуточные ошибки из `$error`.

## `cache`

`cache(query)` (in-memory) или конфиг (`adapter` / `namespace` / `staleAfter` / `key` / `swr` / `dedupe` /
`purge` / `fillOnAbort`).

По умолчанию `cache(query)` также [объединяет одновременные чтения](/ru/api/queries#sharing-reads).
Для независимых запусков используйте `cache(query, { dedupe: false })`.

```ts
cache(productsQuery, { staleAfter: 30_000, swr: true, purge: loggedOut });
cache(feedQuery, { swr: { silent: true }, fillOnAbort: true });
```

- **`swr: { silent: true }`** — упавшая фоновая ревалидация продолжает тихо отдавать
  stale-запись: `$error`/`$status` не тронуты, `finished.fail` для наблюдателей всё же
  срабатывает (и `startAsync` реджектится).
- **`fillOnAbort: true`** — ВЫТЕСНЕННОМУ рану дают долететь, чтобы его ответ всё-таки
  лёг в кэш; рвётся только его связь с `$data`/статусом. Явный `cancel`/`reset`
  абортит по-настоящему.

## `timeout`

Дедлайн одной попытки (мс): прерывает запрос в полёте и **роняет** прогон (ретраябельно), если
превышен. `0` — выкл. Не путать с `refetchInterval` (частота поллинга).

```ts
timeout(reportQuery, 5000); // сдаёмся на одной попытке через 5с
```

## `debounce`

Подождать N мс перед запуском; более новый запуск той же полосы, стартовавший во время
ожидания, вытесняет этот **до похода в сеть** — честный debounce для поиска по мере
ввода под `TAKE_LATEST`. `0` отключает.

```ts
debounce(searchQuery, 300); // или createQuery({ debounce: 300 })
```

## `fallback`

Если последняя попытка завершилась ошибкой, `fallback` может вернуть данные.
Запрос записывает результат после `mapData` в `$data`, очищает `$error` и возвращает
результат через `startAsync`. Статус остаётся `done`, а `$succeeded` равен `true`.
Флаг `$recovered` показывает, что данные подставлены. Его сбрасывают `reset`,
ответ эффекта или чтение данных из кэша.

**Миграция.** Чтобы обработать подставленные данные, подпишитесь на `finished.recovered`.
Событие передаёт `params`, `result` и исходную ошибку `originalError` до вызова `mapError`.
При подстановке события `finished.done`, `finished.success` и `finished.fail` молчат.
Кэш остаётся без изменений. Связанные через `connectQuery` запросы, `update`
и инвалидация по успеху не запускаются. При отмене и пропуске вызова подстановки
нет. Передайте `null`, чтобы отключить её.

```ts
fallback(productsQuery, []); // пустой список вместо экрана ошибки
fallback(profileQuery, ({ error, params }) => cachedProfileOr(params, error));
```

Типы аргументов выводятся из запроса. При использовании `mapParams` функции `concurrency.key` и
`fallback` получают публичные параметры, а `cache.key` получает параметры эффекта.
Значение `fallback` проходит через `mapData`. Если раньше вы возвращали уже преобразованные данные,
верните объект в формате ответа эффекта.

```ts
// loadUserFx: Effect<number, { name: string }, Error>
const profile = createQuery({
  effect: loadUserFx,
  mapParams: (key: string) => Number(key),
  mapData: ({ result }) => result.name,
  initialData: 'Guest',
});
cache(profile, { key: (id) => id.toFixed() });
fallback(profile, ({ params }) => ({ name: params.toUpperCase() }));
setQueryData(profile, (name) => name.trim());
```

Здесь `setQueryData` принимает строку или функцию, которая возвращает строку. Чтобы восстановить
начальное значение, вызовите `profile.reset()`. Если указываете тип запроса вручную, шестой параметр
`Query` задаёт тип параметров эффекта. Для этого примера проще использовать `typeof profile`.

## `keepFresh`

Рефетчит запрос его **последними параметрами** при изменении стора-`source` **или** при срабатывании
`@@trigger` — свежесть по зависимости (фильтры, локаль, пользователь, успешная мутация, ping по
websocket). No-op до первого запуска и пока disabled.

```ts
keepFresh(productsQuery, { source: $filters }); // или source: [$filters, $locale]

// triggers: что угодно с протоколом @@trigger или обычный effector Event
keepFresh(productsQuery, { triggers: [createProductMutation, tabFocused] });
```

`triggers` принимает наши же query/mutation (они реализуют `@@trigger` — `fired` = `finished.done`),
триггеры web-API из [withease](https://withease.effector.dev/), совместимые с farfetched триггеры
или сырой `Event`. У каждого триггера `setup` дёргается один раз при подключении и остаётся активным
на всё время жизни приложения.

## Протокол `@@trigger`

Каждый query и mutation **является** [`@@trigger`](https://withease.effector.dev/protocols/trigger.html):
`query['@@trigger']()` возвращает `{ fired, setup, teardown }`, где `fired` — это `finished.done`.
Поэтому запрос можно отдавать в `keepFresh({ triggers })` **самого farfetched** (и наоборот), либо в
любого потребителя протокола:

```ts
import { keepFresh } from '@farfetched/core';

keepFresh(someFarfetchedQuery, { triggers: [ourQuery] }); // ourQuery успешен → farfetched рефетчит
```

`isTrigger(x)` сужает тип к протоколу. Наши юниты — always-on триггеры: `setup`/`teardown` есть для
совместимости с протоколом, но не гейтят срабатывание (запрос живёт своим scoped-жизненным циклом).

## `applyBarrier`

Навешивает на готовый query/mutation [barrier](/ru/recipes/auth-barrier) (например 401 → обновить
токен → продолжить). `null` — отвязать.

```ts
const auth = createBarrier({ perform: refreshTokenFx });
applyBarrier(userQuery, auth);
```

## Повторное применение оператора

Последнее значение настройки заменяет предыдущее, в том числе стор из опций при создании
запроса. Например, `retry(load, 0)` отключит повторы независимо от `$times` в примере выше.
При замене или отключении кеша прежнее событие `purge` отвязывается от этого запроса.
Чтобы сохранить очистку кеша, укажите событие в новой конфигурации.

У `concurrency` поля `strategy` и `key` меняются независимо. Передайте `key: null`, чтобы
убрать разделение по ключу. Для отключения `fallback` или `applyBarrier` передайте `null`.

Вызовы `keepFresh`, `invalidate` и `update` добавляют независимые связи. Если зарегистрировать
два источника через `keepFresh`, изменение любого из них обновит запрос.

---

Всё это эквивалентно соответствующей опции `createQuery({ … })` — выбирай, что читается лучше.
Рабочий пример: [`examples/operators.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/operators.ts).
