# TanStack Start

Откройте `/users?q=Marg`. Сервер покажет в списке Маргарет. Нажмите
**Filter by Ada**, откройте карточку Ады и вернитесь к списку. При переходах
[загрузчики маршрутов](https://tanstack.com/router/latest/docs/framework/react/guide/data-loading)
выполняются в браузере. Каждый загрузчик передаёт своей странице снимок состояния.

## Запуск примера

[Приложение](https://github.com/Olovyannikov/effector-refetch/tree/main/examples/tanstack-start)
работает на локальных данных. Установите зависимости в корне репозитория
и выполните команды ниже.

```bash
pnpm build
pnpm -C examples/tanstack-start install --frozen-lockfile
pnpm -C examples/tanstack-start dev
```

::: details Vite, роутер и корневой маршрут

[Плагин Start](https://tanstack.com/start/latest/docs/framework/react/build-from-scratch)
создаёт `src/routeTree.gen.ts` при запуске или сборке приложения.

**`vite.config.ts`**

<<< @/../examples/tanstack-start/vite.config.ts

**`src/router.tsx`**

<<< @/../examples/tanstack-start/src/router.tsx

**`src/routes/__root.tsx`**

<!-- prettier-ignore -->
<<< @/../examples/tanstack-start/src/routes/__root.tsx

:::

## Запросы и серверные функции

Загрузчик может работать на сервере и в браузере. Читайте данные внутри
обработчиков `createServerFn`. Эффект передаёт в серверную функцию свой
сигнал отмены. Стабильное `name` запроса даёт стору одинаковый идентификатор
в обеих сборках.

**`src/model.ts`**

<<< @/../examples/tanstack-start/src/model.ts

## Отдельный форк для каждой загрузки

Проверьте сигнал перед началом работы. Свяжите `query.cancel` с сигналом
загрузчика в этом форке и удалите подписку в `finally`. Сигнал не должен
попадать в `params`, иначе он станет частью снимка.

На сервере форк включает `$queryServer`. При сбое загрузчик пробрасывает
исходную ошибку. В этом справочнике успешный ответ `null` означает, что
пользователя нет. После поиска только этот результат превращается в 404.

**`src/load.ts`**

<<< @/../examples/tanstack-start/src/load.ts

## Гидратация

Роутер передаёт результат загрузчика в браузер. Создайте скоуп из этих
значений до отрисовки дочернего компонента с `useUnit`. Повторный запрос
при монтировании не нужен. Новый снимок заменяет скоуп страницы, поэтому
общее состояние интерфейса храните выше него.

**`src/PageScope.tsx`**

<<< @/../examples/tanstack-start/src/PageScope.tsx

## Список и карточка

`users.index.tsx` и `users.$id.tsx` занимают одно и то же место в корневом
маршруте. Список показывается на `/users`, а при открытии карточки исчезает.
`validateSearch` принимает строковый фильтр. Благодаря `loaderDeps` изменение
`q` запускает новую загрузку.

**`src/routes/users.index.tsx`**

<<< @/../examples/tanstack-start/src/routes/users.index.tsx

**`src/routes/users.$id.tsx`**

<<< @/../examples/tanstack-start/src/routes/users.$id.tsx

Для повторного использования ответов [перенесите кэш отдельно](/ru/recipes/ssr-and-testing#cache-transfer).
Пример с несколькими операциями есть в [рецепте отмены запросов](/ru/recipes/cancellation).
