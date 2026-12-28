# Интеграция с TanStack Query и Apollo

При переносе экрана передайте в `createUserScope(client)` клиент, который
уже использует приложение. Клиент хранит кэш и объединяет одинаковые запросы.
Запрос Effector даёт доступ к `$data`, `$status` и `cancel`. Адаптеры не требуют
установки обоих клиентов. Выберите **один** пример и сохраните его в
`interop-tanstack.ts` или `interop-apollo.ts`.

## TanStack Query 5

```bash
npm i @tanstack/query-core@5
```

<<< @/../examples/interop-tanstack.ts

`withTanstackCache` вызывает `fetchQuery`. Повторный запрос с тем же ID
в течение минуты вернёт пользователя из кэша. Включайте ресурс в ключ.
С ключом по умолчанию `['effector-refetch', params]` разные запросы могут
попасть в одну запись. Обработчик можно вызвать без контекста запроса,
поэтому он читает `ctx?.signal`.

## Apollo Client 4

```bash
npm i @apollo/client@4 graphql@16 rxjs@7
```

<<< @/../examples/interop-apollo.ts

`apolloHandler` передаёт GraphQL-документ и переменные в `client.query`.
В `document` можно передать и функцию от параметров. При `cache-first` Apollo
ищет все запрошенные поля в нормализованном кэше. Если политика допускает
частичные данные, обработчик вернёт их. Если `data` равно `undefined`,
обработчик пробросит ошибку Apollo, когда она есть.

## Запуск в скоупе

Для Apollo замените путь импорта на `./interop-apollo.js`.

```ts
import { allSettled } from 'effector';
import { createUserScope, userQuery } from './interop-tanstack.js';

const scope = createUserScope();
await allSettled(userQuery.start, { scope, params: 7 });
console.log(scope.getState(userQuery.$data));
```

В браузере передайте этот скоуп провайдеру. Для SSR создавайте на каждый
запрос отдельный клиент с абсолютным URL. Два форка с одним клиентом
разделяют его кэш. Сам клиент в `serialize(scope)` не попадёт.

Оба адаптера передают в транспорт сигнал запуска, который начал загрузку.
Apollo использует `context.fetchOptions.signal`. Когда клиент объединяет
запросы, отмена первого запуска может прервать загрузку для всех участников.

Чтобы получить свежие данные, сначала инвалидируйте запись в клиенте.
Даже `refresh` может прочитать внешний кэш. Не добавляйте второй срок свежести
через `cache`. Если в приложении ещё нет клиента, посмотрите встроенный
[кэш](/ru/api/operators#cache) и [рецепт GraphQL](/ru/recipes/graphql).
