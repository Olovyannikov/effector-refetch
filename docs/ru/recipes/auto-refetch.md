# Авто-рефетч и поллинг

## Поллинг — `refetchInterval`

Таймер запускается после завершения вызова. Если загрузка занимает две секунды,
а интервал равен пяти секундам, следующий запрос начнётся через семь секунд
после первого. Повторные попытки входят в тот же вызов. При очередном опросе
`refresh` использует последние параметры и обходит кэш.

Если запрос принимает и `null`, и `undefined`, при опросе сохраняется точное
значение. После `start(null)` опрос использует ключ `null`, а после
`start(undefined)` переключается на ключ `undefined`. Публичный стор `$params`
в обоих случаях показывает `null`.

```ts
import { createStore } from 'effector';
import { createQuery } from 'effector-refetch';

const $pollMs = createStore(5_000);
const stats = createQuery({ effect: fetchStatsFx, refetchInterval: $pollMs });
stats.start();
```

Задайте положительный интервал до `2_147_483_647` мс включительно (около 24,9 дня).
При большем значении таймер может переполниться и срабатывать каждую миллисекунду.
Поэтому библиотека приостанавливает опрос при превышении лимита, а также при нуле,
отрицательном значении или `NaN`. Ручные вызовы продолжают работать. Когда стор
снова задаст допустимый интервал, включённый запрос, который уже запускали,
возобновит опрос с последними параметрами.

Опрос также приостанавливается, если отключить запрос. У каждого скоупа свой таймер.
Таймер работает вне Effector, поэтому `allSettled` может завершиться между
опросами. Когда скоуп завершит работу, события без привязки снова попадут
в корневое состояние. Если другой запрос удерживает скоуп занятым, у таймера
и браузерных обработчиков остаётся одно общее ожидание. Привязывайте внешние
обработчики к нужному скоупу через `scopeBind`.

`cancel` останавливает опрос в этом скоупе и сохраняет последний результат.
Смена интервала или повторное включение запроса сами по себе опрос не возобновляют.
Таймер снова запустится после завершения следующего принятого вызова `start`
или `refresh`, если опрос включён. Это касается и обновлений через `keepFresh`
и события браузера, поэтому при уходе со страницы снимайте обработчики.
`reset` также очищает результат и возвращает статус `initial`.

## По фокусу окна / реконнекту

Эти обработчики обновляют данные в браузере, если запрос уже запускался и включён.
Передайте скоуп, в котором работает запрос. Если приложение не использует скоупы,
опустите второй аргумент. Вызовите `dispose` при размонтировании компонента.

```ts
import { refetchOnWindowFocus, refetchOnReconnect } from 'effector-refetch';

const stopFocus = refetchOnWindowFocus(userQuery, scope);
const stopReconnect = refetchOnReconnect(userQuery, scope);

export function dispose() {
  stopFocus();
  stopReconnect();
}
```

Если два компонента подписаны на возврат фокуса для одного запроса в одном
скоупе, каждое событие фокуса запускает одно обновление. Каждый компонент может
безопасно вызвать свою функцию отписки несколько раз. Последняя отписка снимает
обработчик и сохраняет уже начатый запрос. У восстановления соединения свой
обработчик. Для отдельных событий действует обычная политика конкурентности запроса.

Обработчики передают каждое событие в скоуп сразу. Пока запрос ждёт снятия
барьера, у всех браузерных обработчиков одно общее ожидание завершения работы
скоупа, сколько бы раз пользователь ни переключал вкладки.

Запрос и функции обновления должны использовать один экземпляр Effector.
Если запрос создан другим экземпляром, `refetchOnWindowFocus`,
`refetchOnReconnect` и `keepFresh` при подключении выбросят ошибку
`Use one Effector runtime`. Это возможно даже с одной установленной версией,
если в приложении смешаны `require` и `import`. При SSR передайте на клиент
сериализованный снимок и создайте запрос в клиентской сборке.

## Offline / сетевой режим

Сохраните пример в файле `stats-query.ts`. Он опрашивает счётчик посетителей
и возвращает `null` в поле `visitors`, если данные недоступны. Порядок событий
описан в разделе [повторные попытки и fallback](/ru/recipes/error-handling#poll-recovery).

<<< @/../examples/stats-query.ts

[Сетевой барьер](/ru/recipes/auth-barrier) задерживает новые запросы без сети.
Ожидающий запрос остаётся в `pending` до восстановления связи или отмены.
Потеря связи не останавливает уже отправленный запрос. Для индикации
состояния сети используйте `network.$online`.

```ts
import { fork, scopeBind } from 'effector';
import { createNetworkBarrier } from 'effector-refetch';
import { createStatsQuery } from './stats-query.js';

const scope = fork();
const network = createNetworkBarrier({ scope });
const stats = createStatsQuery(network);
const start = scopeBind(stats.start, { scope });
const cancel = scopeBind(stats.cancel, { scope });

start();

export function dispose() {
  cancel();
  network.stop();
}
```

При восстановлении связи барьер пропускает ожидающие запросы. Отдельная подписка
`refetchOnReconnect` запросила бы ещё одно обновление. При завершении работы
сначала отмените ожидающие запросы. Сам `network.stop()` только снимает обработчики.

По умолчанию чтение кэша тоже ждёт подключения. Если данные можно показывать
офлайн, передайте `{ scope, allowOfflineCache: true }` в `createNetworkBarrier`.
При промахе кэша и фоновом обновлении запрос по-прежнему дождётся подключения.

## Рефетч при изменении источника — `keepFresh`

`keepFresh` повторяет запрос с последними параметрами при изменении стора
или срабатывании события. Отключённые запросы и запросы в состоянии `initial`
пропускаются.

```ts
import { createEvent } from 'effector';
import { keepFresh } from 'effector-refetch';

const profileUpdated = createEvent();
keepFresh(userQuery, { source: $locale, triggers: [profileUpdated] });
```

Если язык должен изменить параметры запроса, передайте новое значение
в `userQuery.start` через `sample`.

## Триггеры web-API (`@withease/web-api`)

Передайте обоим трекерам общие события. Вызовите `setup` при монтировании,
а `teardown` при размонтировании в том же скоупе. События трекеров можно
передать прямо в `keepFresh`.

```ts
import { createEvent } from 'effector';
import { trackPageVisibility, trackNetworkStatus } from '@withease/web-api';
import { keepFresh } from 'effector-refetch';

export const setup = createEvent();
export const teardown = createEvent();
const page = trackPageVisibility({ setup, teardown });
const network = trackNetworkStatus({ setup, teardown });

keepFresh(dashboardQuery, { triggers: [page.visible, network.online] });
```

Можно также передать `network.$online` в опцию `enabled` запроса.
Отключённый запрос пропускает вызов. Закрытый барьер оставляет его в ожидании.

## Композиция с patronum

Используйте [patronum](https://patronum.effector.dev/operators/), чтобы дождаться
паузы при вводе, запускать и останавливать таймер или ограничить частоту обновлений
по кнопке. `keepFresh` использует последнюю строку поиска, поэтому до первого
поиска таймер ничего не загружает.

```ts
import { createEvent } from 'effector';
import { keepFresh } from 'effector-refetch';
import { interval } from 'patronum/interval';
import { debounce } from 'patronum/debounce';
import { throttle } from 'patronum/throttle';

export const queryChanged = createEvent<string>();
export const pageOpened = createEvent();
export const pageClosed = createEvent();
export const refreshClicked = createEvent();

debounce({ source: queryChanged, timeout: 300, target: searchQuery.start });
const { tick } = interval({ timeout: 10_000, start: pageOpened, stop: pageClosed });
const refresh = throttle({ source: refreshClicked, timeout: 1000 });
keepFresh(searchQuery, { triggers: [tick, refresh] });
```

### Поллинг и SSR

Включите [`$queryServer`](/ru/recipes/ssr-and-testing#ssr) в каждом серверном скоупе,
чтобы отключить таймер опроса. На сервере барьер остаётся открытым, даже если
среда предоставляет только часть полей `navigator`. Подставьте абсолютный URL
вашего API.

```ts
import { allSettled, fork } from 'effector';
import { $queryServer, createNetworkBarrier } from 'effector-refetch';
import { createStatsQuery } from './stats-query.js';

const stats = createStatsQuery(createNetworkBarrier(), 'https://example.org/api/stats');

export async function loadStats() {
  const scope = fork({ values: [[$queryServer, true]] });
  await allSettled(stats.start, { scope });
  return scope.getState(stats.$data);
}
```

`allSettled` дожидается текущего вызова, включая задержки между попытками.
Серверный режим отключает будущие опросы. Повторные попытки и `fallback`
продолжают работать.
