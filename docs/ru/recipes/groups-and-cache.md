# Группы и доступ к кэшу

## Инвалидация группы запросов

[Фабрика](/ru/recipes/defaults) регистрирует каждый созданный запрос, поэтому их можно
перезапросить вместе — эффектор-овский аналог `queryClient.invalidateQueries`:

```ts
import { createQueryFactory } from 'effector-refetch';

const { createQuery, invalidate } = createQueryFactory();

const todos = createQuery({ effect: fetchTodosFx });
const profile = createQuery({ effect: fetchProfileFx });

// перезапросить все запросы, которые уже запускались
invalidate();

// или сузить предикатом (получает объект запроса)
invalidate({ predicate: (q) => q === todos });
```

`invalidate` — обычное событие: scope-корректное и композируемое,
`sample({ clock: refreshClicked, target: invalidate })`. Перезапрашиваются только запросы, которые
уже выполнялись, с их последними параметрами.

В SSR и тестах у него необязательный payload, поэтому `allSettled` требует явный `params`:

```ts
await allSettled(invalidate, { scope, params: undefined }); // все
await allSettled(invalidate, { scope, params: { predicate: (q) => q === todos } });
```

Нужны отдельные группы — используйте несколько фабрик.

## Отмена группы запросов

На том же реестре построен `cancel`: он прерывает запросы в полёте у всех квери, которые
создала фабрика:

```ts
const { createQuery, cancel } = createQueryFactory();

cancel(); // прервать всё, что в полёте
await allSettled(cancel, { scope }); // SSR и тесты
```

Предиката, в отличие от `invalidate`, у него нет: отмена простаивающей квери — и так no-op,
поэтому «отменить всё» ничего не стоит, а сузить до одной — это просто `todos.cancel()`.
Мутации фабрика не регистрирует, их это не касается.

Его естественная пара — аборт фреймворка в SSR-лоадере, см.
[Отмену запросов](/ru/recipes/cancellation#мост-для-внешнего-abortsignal-ssr-лоадеры).

## Сброс группы при выходе из аккаунта {#group-reset}

Соберите обычные и JSON-запросы с данными пользователя в одной фабрике. Передайте
в `resetOn` событие выхода из аккаунта или список событий. Каждое из них вызывает
`session.reset` в текущем скоупе. Дождитесь сброса перед загрузкой данных нового пользователя.

```ts
import { allSettled, createEvent, fork } from 'effector';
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
await allSettled(loggedOut, { scope });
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
