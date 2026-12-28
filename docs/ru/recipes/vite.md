# Vite (SPA)

В приложении на Vite и React запустите первый запрос из точки входа.
React сразу покажет индикатор загрузки. Повторный рендер компонента
не отправит второй запрос.

```bash
npm i effector effector-react effector-refetch
```

## Модель

Сохраните код в `src/vite-users.ts`. В примере `GET /api/users` возвращает
JSON-массив вида `[{"id":1,"name":"Ada"}]`.

<<< @/../examples/vite-users.ts

## Запуск и рендер в одном скоупе

Сохраните компонент в `src/vite-app.tsx`, а точку входа в `src/main.tsx`.
Через `scopeBind` модель запускается в том же форке, который `Provider`
передаёт в `useUnit`. Кнопка повтора вызывает `refresh` в обход кэша.

<<< @/../examples/vite-app.tsx

```tsx
// src/main.tsx
import { scopeBind } from 'effector';
import { Provider } from 'effector-react';
import { createRoot } from 'react-dom/client';
import { App } from './vite-app.js';
import { appStarted, createAppScope } from './vite-users.js';

const scope = createAppScope();
scopeBind(appStarted, { scope })();

createRoot(document.getElementById('root')!).render(
  <Provider value={scope}>
    <App />
  </Provider>,
);
```

## Публичные данные после перезагрузки

Для общедоступного справочника замените вызов на `createAppScope(true)`.
Настройка `cache` включает кэширование и задаёт срок свежести в одну минуту.
Адаптер хранит запись в браузере до часа. Установка одного только адаптера
не включает кэширование запроса.

Для данных конкретного пользователя оставьте кэш в памяти и создавайте
новый скоуп при смене сессии. См. [перенос кэша](/ru/recipes/ssr-and-testing),
[интеграцию с роутерами](/ru/recipes/router) и [devtools](/ru/api/devtools).

## Тест запуска

Подмените эффект в тестовом форке. Перед чтением результата `allSettled`
дождётся завершения работы, запущенной событием.

```ts
import { allSettled, fork } from 'effector';
import { expect, it } from 'vitest';
import { appStarted, usersQuery } from './vite-users.js';

it('loads the directory on startup', async () => {
  const users = [{ id: 1, name: 'Ada' }];
  const scope = fork({ handlers: [[usersQuery.effect, () => users]] });
  await allSettled(appStarted, { scope });
  expect(scope.getState(usersQuery.$data)).toEqual(users);
});
```
