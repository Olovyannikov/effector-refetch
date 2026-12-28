# Роутеры и загрузчики

## Загрузчик React Router

Загрузчик React Router может вернуть результат `query.startAsync` напрямую.
Этот промис относится к конкретному переходу. С `allSettled` пришлось бы ждать
и посторонние эффекты в том же скоупе, а общая подписка на `finished.finally`
может получить результат другого запроса.

Сохраните пример в `react-router.tsx`. Создайте маршрут один раз на скоуп
приложения и выделите ему отдельный запрос. Событие `cancel` отменяет все
активные вызовы этого запроса в скоупе. Сначала проверьте, не отменён ли
переход. При новом переходе снимите предыдущую подписку на сигнал отмены,
а при выходе из загрузчика снимите текущую.

<<< @/../examples/react-router.tsx

```tsx
import { fork } from 'effector';
import { Provider } from 'effector-react';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { createUserRoute } from './react-router.js';

const scope = fork();
const router = createBrowserRouter([createUserRoute(scope)]);

export function App() {
  return (
    <Provider value={scope}>
      <RouterProvider router={router} />
    </Provider>
  );
}
```

Компонент получает данные завершённого перехода через `useLoaderData`.
Ошибки загрузчика обрабатывает граница ошибок маршрута. При повторном визите
в течение 30 секунд свежий кэш избавит от HTTP-запроса. Без форка вызывайте
`query.startAsync(id)` напрямую. Для [SSR](/ru/recipes/ssr-and-testing)
создавайте скоуп на каждый запрос и укажите доступный серверу адрес API.

## Роутеры Effector

`attachToRoute` запускает запрос при открытии маршрута, преобразует данные
события через `mapParams` и сбрасывает запрос при закрытии. Если `params`
маршрута уже подходят запросу, опустите `mapParams`. Примеры используют
локальные данные и историю в памяти. В браузере можно передать
`createBrowserHistory()`.

- По умолчанию `restartOnUpdate` равен `true`. При `false` маршрут с событиями
  `opened`, `updated` и `closed` запускает запрос один раз за посещение, даже
  если роутер повторно отправляет `opened` при смене параметров.
- `resetOnClose: false` сохраняет данные и оставляет активные запросы в работе.
  Следующее открытие снова запустит запрос. Флаг открытия хранится в форке
  и не сериализуется. [Передайте свежий кэш](/ru/recipes/ssr-and-testing#cache-transfer),
  чтобы избежать повторной загрузки при открытии маршрута после гидратации.

### atomic-router

Сохраните модель в `atomic-router.ts`. Передавайте историю прямо в `setHistory`.

<<< @/../examples/atomic-router.ts

```ts
import { allSettled, fork } from 'effector';
import { createMemoryHistory } from 'history';
import { router, userQuery } from './atomic-router.js';

const scope = fork();
const history = createMemoryHistory({ initialEntries: ['/users/1'] });
await allSettled(router.setHistory, { scope, params: history });
console.log(scope.getState(userQuery.$data));
```

### @effector/router

Сохраните модель в `effector-user-route.ts`. Оберните историю в `historyAdapter`.
Команда `npx tsx examples/effector-router.ts` покажет первое открытие, смену ID
и закрытие маршрута.

<<< @/../examples/effector-user-route.ts

<<< @/../examples/effector-router.ts

`attachToRoute` реагирует на переходы. Если после перехода нужно отдельно
дождаться готовности данных для отображения, используйте
[`chainRoute`](https://router.effector.dev/core/chain-route.html).
