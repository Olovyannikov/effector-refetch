# Авторизация и барьеры

Пока барьер закрыт, запрос ждёт до вызова `mapParams`, чтения кеша и запуска эффекта.
Это касается и `prefetch`. Даже свежая запись из кеша дождётся входа. Уже отправленные
сетевые запросы продолжают выполняться.

## Дождаться входа

Если состояние авторизации уже хранится в сторе, передайте его в `active`.
При `true` барьер закрыт с первого запроса, в том числе в новом `fork`.

```ts
import { createEvent, createStore } from 'effector';
import { createBarrier, createQuery } from 'effector-refetch';

const authorized = createEvent();
const loggedOut = createEvent();
const $unauthorized = createStore(true)
  .on(authorized, () => false)
  .reset(loggedOut);

const auth = createBarrier({ active: $unauthorized });
const profile = createQuery({ effect: getProfileFx, barrier: auth });
```

Если вызвать `profile.start()` до входа, `getProfileFx` дождётся `authorized`.
После `loggedOut` новые запросы снова будут ждать. Оставьте запрос входа вне этого барьера,
иначе он тоже будет ждать авторизации. Если запуски до входа нужно пропускать без повтора,
передайте в [`enabled`](/ru/api/queries#опции) стор `$authorized`, который равен `true` после входа.

Если отдельного стора нет, задайте начальное состояние и управляйте барьером событиями.

```ts
import { sample } from 'effector';
import { createBarrier } from 'effector-refetch';

const auth = createBarrier({ active: true });
sample({ clock: authorized, target: auth.unlock });
sample({ clock: loggedOut, target: auth.lock });
```

### Кеш для разных аккаунтов

Передавайте номер поста при запуске, а идентификатор аккаунта берите из стора. Например,
пользователь может открыть пост 7, пока приложение ещё определяет активный аккаунт.

```ts
import { createBarrier, createQuery } from 'effector-refetch';

const session = createBarrier({ active: $accountId.map((id) => id === null) });
const post = createQuery({
  effect: loadPostFx,
  barrier: session,
  source: $accountId,
  mapParams: (postId: number, accountId) => ({ accountId, postId }),
  cache: true,
});

post.start(7);
```

После входа запрос прочитает `$accountId` в том же скоупе. Пара идентификаторов станет
ключом кеша по умолчанию и аргументом эффекта. При повторной попытке запрос снова
дождётся открытия барьера и использует ту же пару. Если задаёте `cache.key` вручную,
включите в ключ идентификатор аккаунта.

Если барьер закрылся во время асинхронного чтения кеша, запрос отбросит результат
и заново проверит кеш после открытия. Закрытие барьера сохраняет видимые `$data`.
При выходе вызовите `post.reset`, чтобы очистить экран и отменить ожидающие запросы.
Отдельно удалите из кеша записи, которые нельзя оставлять на устройстве.

## Обновить токен при 401

```ts
import { sample } from 'effector';
import { createBarrier, createQueryFactory } from 'effector-refetch';

// barrier запускает рефреш при блокировке и разблокируется, когда рефреш завершится
const authBarrier = createBarrier({ perform: refreshTokenFx });

// все query/мутации этой фабрики ждут на barrier
const { createQuery, createMutation } = createQueryFactory({ barrier: authBarrier });

const profile = createQuery({
  effect: getProfileFx, // бросает { status: 401 } при протухшем токене
  retry: { times: 1, filter: ({ error }) => error.status === 401 },
});

// при 401 — блокируем barrier, что запускает refreshTokenFx
sample({
  clock: getProfileFx.failData,
  filter: (error) => error.status === 401,
  target: authBarrier.lock,
});
```

Что происходит при протухшем токене:

1. `getProfileFx` падает с `401` → barrier **блокируется**, запускается `refreshTokenFx`.
2. `retry` планирует повтор — но он **ждёт на barrier**.
3. Другие запросы, стартовавшие тем временем, тоже встают в очередь.
4. `refreshTokenFx` завершается → barrier **разблокируется** → повтор (и очередь) выполняются со свежим токеном.

## Попробуйте вживую

Протухните токен и нажмите **Fetch ×3**: один `401` блокирует barrier, рефреш выполняется
**один раз**, а все повторные запросы после разблокировки продолжаются и успешно завершаются:

<AuthBarrierDemo>
<template #code>

```ts
import { createEffect, sample } from 'effector';
import { createBarrier, createQuery, createRequestFx } from 'effector-refetch';

let token = 'valid';

// имитация защищённого API: 401, пока токен протух
const fetchDataFx = createRequestFx(async (id: number) => {
  await sleep(500);
  if (token !== 'valid') throw Object.assign(new Error('Unauthorized'), { status: 401 });
  return { id, secret: `data-${id}` };
});

// рефреш: выполняется ОДИН раз на блокировку, barrier откроется по его завершении
const refreshTokenFx = createEffect(async () => {
  await sleep(1200);
  token = 'valid';
});

const authBarrier = createBarrier({ perform: refreshTokenFx });

const dataQuery = createQuery({
  effect: fetchDataFx,
  barrier: authBarrier, // каждый запуск — включая повторы — ждёт, пока barrier заблокирован
  retry: 1, //             упавшая с 401 попытка доигрывается после рефреша
  concurrency: 'TAKE_EVERY',
});

// 401 блокирует barrier → стартует refreshTokenFx, повторы встают в очередь
sample({
  clock: fetchDataFx.failData,
  filter: (error) => error.status === 401,
  target: authBarrier.lock,
});

dataQuery.start(1); // с протухшим токеном: 401 → lock → рефреш → повтор успешен
```

</template>
</AuthBarrierDemo>

## API

```ts
import { createBarrier } from 'effector-refetch';

const barrier = createBarrier();
barrier.lock();
barrier.unlock();
barrier.$locked; // Store<boolean>
```

- По умолчанию барьер открыт. `active: true` закрывает его до первого `unlock()`.
- С `active: $store` барьер закрыт, пока стор равен `true` или действует ручная блокировка.
  `unlock()` снимает только ручную блокировку.
- `perform` запускается один раз при переходе в ручную блокировку через `lock()`.
  Успех и ошибка снимают эту блокировку. Начальное состояние и изменения стора не запускают эффект.

Подключите барьер через опцию `barrier` или вызовите `applyBarrier` для готового запроса
или мутации. Чтобы отсоединить барьер, передайте `null`.

```ts
import { applyBarrier, createQuery } from 'effector-refetch';

const q = createQuery({ effect: fx, barrier: authBarrier });
// или после создания:
applyBarrier(existingQuery, authBarrier);
```

## Лочить надо на самой ошибке, а не на `finished.fail`

`finished.fail` срабатывает только на **финальной** ошибке — когда ретраи уже исчерпаны.
Блокировка по нему опаздывает: ретрай уже ушёл с протухшим токеном. Вешайте `lock` на сырой
эффект (`fx.failData`) — он стреляет на самом первом `401`:

```ts
import { sample } from 'effector';

// ✅ срабатывает на первом 401, до планирования ретрая
sample({ clock: getProfileFx.failData, filter: (e) => e.status === 401, target: authBarrier.lock });

// ❌ только после того, как все ретраи уже провалились
sample({
  clock: profile.finished.fail,
  filter: ({ error }) => error.status === 401,
  target: authBarrier.lock,
});
```

Если HTTP-слой сам обрабатывает `401`, вызовите `scopeBind` внутри обработчика эффекта
**до первого `await`**. После ответа сервера вызовите сохранённую функцию. Тогда блокировка
сработает в том же скоупе, из которого запустили запрос. Передайте барьер в
`createProtectedRequestFx(authBarrier)`, а полученный эффект используйте в запросе.

<<< @/../examples/scoped-request.ts

## Бесконечные запросы

`createInfiniteQuery` принимает `barrier` и `retry`, поэтому постраничные ленты получают тот
же сценарий: `start`, `fetchNext` и `fetchPrevious` ждут, пока барьер закрыт, и повторная
попытка загрузки страницы ждёт тоже — именно она переигрывает упавшую на `401` страницу
после обновления токена.

```ts
import { createInfiniteQuery } from 'effector-refetch';

const feed = createInfiniteQuery({
  effect: fetchPageFx,
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.next,
  barrier: authBarrier,
  retry: { times: 1, filter: ({ error }) => error.status === 401 },
});
```

При `refetchAll` каждая попытка загрузить страницу ждёт открытия барьера. Если в
середине списка приходит 401, после обновления токена повторяется запрос этой страницы.
Если попытки закончились или `retry.filter` отклонил ошибку, на экране остаются прежние
страницы. Ошибка доступна в `$error`, а `$status` принимает значение `'fail'`.
Смена фильтра или `reset` прерывает ожидание барьера для устаревшей загрузки.

Загрузите страницу-другую, протухните токен и подгрузите следующую: `401` блокирует барьер,
рефреш выполняется один раз, а повтор страницы продолжается после разблокировки:

<InfiniteAuthBarrierDemo>
<template #code>

```ts
import { createEffect, scopeBind } from 'effector';
import { createBarrier, createInfiniteQuery } from 'effector-refetch';

// рефреш выполняется ОДИН раз на блокировку; барьер откроется по его завершении
const refreshTokenFx = createEffect(async () => {
  await sleep(1200);
  token = 'valid';
});
const authBarrier = createBarrier({ perform: refreshTokenFx });

const fetchPageFx = createEffect(async ({ pageParam }: { params: void; pageParam: number }) => {
  const lock = scopeBind(authBarrier.lock, { safe: true });
  await sleep(450);
  if (token !== 'valid') {
    lock();
    throw new HttpError(401);
  }
  return { items: postsFor(pageParam), next: pageParam < 4 ? pageParam + 1 : null };
});

const feed = createInfiniteQuery<void, number, PostsPage, HttpError>({
  effect: fetchPageFx,
  initialPageParam: 0,
  getNextPageParam: ({ lastPage, lastPageParam }) => (lastPage.next ? lastPageParam + 1 : null),
  barrier: authBarrier, // загрузка страниц ждёт, пока обновляется токен
  retry: { times: 1, filter: ({ error }) => error.status === 401 }, // …а упавшая страница переигрывается
});
```

</template>
</InfiniteAuthBarrierDemo>

Запускаемая версия того же сценария (фейковый API, без сети) — в
[`examples/infinite-auth-barrier.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/infinite-auth-barrier.ts):
`npx tsx examples/infinite-auth-barrier.ts`.

## Scope и SSR

Барьер fork-безопасен: и флаг блокировки, и очередь ожидающих запусков лежат в сторах, поэтому
параллельные scope — SSR-запросы, тесты — блокируются и освобождаются независимо. Блокировка
одного scope не мешает остальным.

::: warning Блокировка после await
Если вызвать `scopeBind` только после `await`, текущий скоуп уже потерян. С опцией
`safe: true` событие в этом случае попадёт в глобальное состояние. Привяжите событие
заранее или используйте `sample` с `fx.failData`.
:::
