# Группы и доступ к кэшу

## Инвалидация группы запросов

[Фабрика](/ru/recipes/defaults) регистрирует созданные через неё запросы.
Событие `api.invalidate` по умолчанию очищает все ключи кэша выбранных запросов.
Запросы, которые уже запускались, повторяются с последними параметрами.
Если запись появилась только через `prefetch`, она удаляется без повторной загрузки.

```ts
import { createQueryFactory } from 'effector-refetch';

const api = createQueryFactory({ cache: true });
const todos = api.createQuery({ effect: fetchTodosFx });
const profile = api.createQuery({ effect: fetchProfileFx });

await Promise.all([todos.startAsync(), profile.startAsync()]);
api.invalidate();
```

Чтобы отложить загрузку до следующего чтения, укажите `revalidate: false`.
Предикат выбирает запросы, а `keys: 'current'` ограничивает очистку ключом
отображаемой записи. В SSR и тестах передайте скоуп и параметры в `allSettled`. Для всей группы укажите `params: undefined`.

```ts
import { allSettled } from 'effector';

await allSettled(api.invalidate, {
  scope,
  params: { predicate: (q) => q === todos, keys: 'current', revalidate: false },
});
```

## Отмена группы запросов

`api.cancel` отменяет активные запросы фабрики в текущем скоупе. Данные и кэш
сохраняются. Мутации продолжают выполняться. Для отмены одного запроса вызовите
`todos.cancel()`.

```ts
import { allSettled } from 'effector';

await allSettled(api.cancel, { scope });
```

Его естественная пара — аборт фреймворка в SSR-лоадере, см.
[Отмену запросов](/ru/recipes/cancellation#мост-для-внешнего-abortsignal-ssr-лоадеры).

## Сброс группы при выходе из аккаунта {#group-reset}

Соберите обычные и JSON-запросы с данными пользователя в одной фабрике. Передайте
в `resetOn` событие выхода из аккаунта или список событий. Каждое из них вызывает
`session.reset` в текущем скоупе. Дождитесь сброса перед загрузкой данных нового пользователя.

```ts
import { allSettled, createEvent, fork, scopeBind } from 'effector';
import { createQueryFactory } from 'effector-refetch';

const loggedOut = createEvent();
const accountChanged = createEvent<number>();
const session = createQueryFactory({
  cache: true,
  resetOn: [loggedOut, accountChanged],
});
const profile = session.createQuery({ handler: (id: number) => ({ id }) });
const orders = session.createQuery({ handler: (id: number) => [id] });

const scope = fork();
await allSettled(profile.start, { scope, params: 7 });
await allSettled(orders.prefetch, { scope, params: 7 });
const readOrders = scopeBind(orders.cache.read, { scope });
const before = await readOrders(7); // before?.value → [7]
await allSettled(loggedOut, { scope });
const after = await readOrders(7); // null
```

В этом примере `profile.$data` снова станет `null`, а из кэша исчезнут обе записи,
включая заранее загруженные заказы. Сброс отменяет активные запросы и те, что ждут
в очереди или у барьера. Каждый запрос возвращается в исходное состояние с учётом
`initialData`. Ошибки и параметры очищаются. Мутации сохраняют своё состояние.
Сброс не запускает новые запросы. Запоздалые ответы, в том числе от `prefetch`,
не заполнят кэш снова.

Для одного события достаточно `resetOn: loggedOut`. Фабрика игнорирует данные события,
поэтому `accountChanged(8)` очищает всю группу и не запускает запросы для аккаунта 8.
Стор вызывает сброс при изменении значения. Если передать эффект, сброс произойдёт при
его вызове, даже если операция завершится ошибкой. Для сброса только после успешного
выхода используйте `resetOn: logoutFx.done`.

Если вы уже связали событие выхода с `session.reset` через `sample`, при переходе на
`resetOn` удалите эту связь, чтобы избежать повторной очистки.

Чтобы вызвать сброс напрямую и дождаться асинхронной очистки, используйте
`await allSettled(session.reset, { scope })`. У каждого форка свой автоматический кэш.
Если два запроса или форка используют общий адаптер и пространство имён,
[очистка этого пространства](/ru/api/queries#очистка-при-выходе-из-аккаунта)
затронет оба. Для общедоступных данных, которые нужно сохранить при выходе,
выделите отдельную фабрику и пространство имён.

`session.cancel()` сохраняет данные и кэш. Вызов `profile.reset()` возвращает
один запрос в исходное состояние и сохраняет его кэш.

## Чтение и запись данных запроса

Вне скоупа `getQueryData` и `setQueryData` работают с глобальным состоянием
запроса. Для записи в конкретный форк используйте публичные события запроса.

```ts
import { allSettled } from 'effector';

await allSettled(todosQuery.setData, { scope, params: [firstTodo] });
await allSettled(todosQuery.updateData, {
  scope,
  params: (prev) => [...(prev ?? []), newTodo],
});
const todos = scope.getState(todosQuery.$data);
```

Эти [локальные изменения](/ru/api/queries#scoped-writes) удаляют из кэша только
ответ для отображаемой записи. Для правок по результатам мутаций используйте
[`update`](/ru/api/mutations#update) или [`optimisticUpdate`](/ru/recipes/optimistic).

Чтобы изменить ответ в кэше по параметрам и сохранить данные на экране, используйте
[`query.cache`](/ru/api/queries#cache-entry).

## gcTime?

TanStack-овский `gcTime` выгружает записи кэша, когда у них не осталось наблюдателей.
effector-refetch не отслеживает наблюдателей (запросы — обычные юниты, не подписки), поэтому
ближайший аналог — выгрузка по возрасту в адаптере: `inMemoryCache({ maxAge })` /
`localStorageCache({ maxAge })`, плюс `maxEntries` для LRU-лимита.
