# Отмена запросов

Запрос может отбросить результат, пока сама операция продолжает выполняться.
Чтобы прервать и сетевую загрузку, передайте `AbortSignal` запроса в транспорт.

## Откуда берётся сигнал

`createRequestFx` передаёт сигнал вторым аргументом. `createJsonRequestFx`
сам передаёт его в `fetch`.

```ts
import { createQuery, createRequestFx } from 'effector-refetch';

const getUserFx = createRequestFx(async (id: number, { signal }) => {
  const response = await fetch(`/api/users/${id}`, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
});

const userQuery = createQuery({ effect: getUserFx, name: 'user' });
```

Храните сигнал отдельно от параметров запроса. Для гидратации именованный запрос
может сериализовать параметры завершённой операции. Восстановить работающий сигнал
после сериализации не получится. Внешний сигнал передайте в `attachToAbortSignal`
в загрузчике.

## `cancel` против `reset` и `timeout`

| Действие      | Что останавливается                  | Видимые данные         | Исход прерванного вызова                          |
| ------------- | ------------------------------------ | ---------------------- | ------------------------------------------------- |
| `cancel()`    | Все запуски запроса в текущем скоупе | Сохраняются            | `aborted` с причиной `cancelled`                  |
| `reset()`     | Все запуски запроса в текущем скоупе | Очищаются              | `aborted` с причиной `cancelled`                  |
| `TAKE_LATEST` | Предыдущий запуск в той же полосе    | Сохраняются до замены  | `aborted` с причиной `superseded`                 |
| `timeout`     | Текущая попытка                      | Сохраняются при ошибке | `fail`, если попытки закончились и нет `fallback` |

- `cancel` восстанавливает последний завершённый статус и сохраняет `$params` для
  повторного запуска. `reset` возвращает статус `initial` и очищает `$params`,
  `$dataParams` и `$errorParams`.
- При отмене или вытеснении срабатывает `query.aborted`, а `query.settled`
  сообщает `status: 'aborted'`. События `finished` не срабатывают. Отменённый
  `startAsync` отклоняет промис с ошибкой, которую можно проверить через `isAbortError`.
- Таймаут прерывает сетевую попытку. Если вызов завершился ошибкой таймаута,
  срабатывает `finished.fail`, а `settled` сообщает `status: 'fail'`. Проверить
  ошибку можно через `isTimeoutError`. Событие `aborted` при таймауте не срабатывает.

Подробнее см. [отмену запросов](/ru/api/queries#отмена-cancel-reset).
Для [бесконечной ленты](/ru/api/pagination#отмена-загрузки) `feed.cancel()` сохраняет
страницы и курсоры, а `feed.reset()` очищает их. У ленты нет события `aborted`.

Отмена мутации по умолчанию откатывает её незавершённую
[оптимистическую правку](/ru/recipes/optimistic). Изменение, которое сервер уже
применил, может потребовать отдельного запроса для отмены.

## Из интерфейса

В [примере с зависимыми запросами](/ru/recipes/dependent-queries) персонаж может
загрузиться раньше локации. Оставьте кнопку доступной на обоих этапах.
`useUnit` привяжет события отмены к скоупу компонента.

```tsx
import { useUnit } from 'effector-react';
import { characterQuery, originQuery } from './character-queries.js';

function StopButton() {
  const [loading, locating, cancelCharacter, cancelOrigin] = useUnit([
    characterQuery.$pending,
    originQuery.$pending,
    characterQuery.cancel,
    originQuery.cancel,
  ]);

  function stop() {
    cancelCharacter();
    cancelOrigin();
  }

  return loading || locating ? (
    <button type="button" onClick={stop}>
      Стоп
    </button>
  ) : null;
}
```

## Мост для внешнего AbortSignal (SSR-лоадеры)

Сохраните [модель персонажа](/ru/recipes/dependent-queries) в файле `character-queries.ts`,
а загрузчик ниже в `character-loader.ts`. Каждый вызов загрузчика создаёт отдельный
скоуп. Отмена загрузки одной страницы не затронет другие скоупы.

<<< @/../examples/character-loader.ts

Если сигнал уже отменён, `attachToAbortSignal` сразу вызывает целевые события.
Проверьте `aborted` перед началом загрузки, поскольку второй раз сигнал не сработает.
Передайте `scope` загрузчика и снимите обработчик в `finally`.
Все целевые события получают сигнал отмены сразу. Пока в скоупе идут запросы,
у моста и браузерных обработчиков одно общее ожидание их завершения.

В маршруте [TanStack Start](/ru/recipes/tanstack-start) передайте в загрузчик сигнал
контроллера. Если обработчик получает `Request`, можно использовать `request.signal`.

```ts
import { loadCharacter } from './character-loader.js';

export function loader({
  params,
  abortController,
}: {
  params: { id: string };
  abortController: AbortController;
}) {
  return loadCharacter(Number(params.id), abortController.signal);
}
```

Если запросы созданы одной [фабрикой](/ru/recipes/groups-and-cache), вместо массива
в `target` можно передать `api.cancel`. Это отменит запросы фабрики в указанном
скоупе. Мутации продолжат выполняться.

## При навигации на клиенте

По умолчанию `attachToRoute` сбрасывает запрос при закрытии маршрута. Чтобы при
уходе со страницы сохранить последний результат, отключите сброс и вызовите
`cancel` при закрытии.

```ts
import { sample } from 'effector';
import { attachToRoute } from 'effector-refetch';

attachToRoute({
  route: userRoute,
  query: userQuery,
  mapParams: ({ params }) => Number(params.id),
  resetOnClose: false,
});
sample({ clock: userRoute.closed, target: userQuery.cancel });
```

Для строки поиска `TAKE_LATEST` вытесняет предыдущий запуск в той же полосе.
Чтобы остановить отдельный зависимый запрос, добавьте явную связь, как в
[модели персонажа](/ru/recipes/dependent-queries).
