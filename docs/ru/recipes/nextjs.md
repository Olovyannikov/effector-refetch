# Next.js (App Router)

Откройте `/?q=Marg`. В HTML уже есть Маргарет Гамильтон и поле поиска
со значением `Marg`. Перейдите в её карточку и нажмите ссылку возврата
к полному списку. Поле очистится, а в списке появятся все пять имён.

## Запуск примера

[Приложение Next.js](https://github.com/Olovyannikov/effector-refetch/tree/main/examples/nextjs)
использует локальные данные и библиотеку из этого репозитория. Установите
зависимости в корне репозитория и выполните команды ниже.

```bash
pnpm build
cd examples/nextjs
npm ci
npm run dev
```

## Модель

Дайте каждому запросу стабильное `name`. Тогда идентификаторы сторов
совпадут в серверной и клиентской сборках. Для сторов приложения, например
`$search`, задайте `sid` явно или подключите
[SWC-плагин Effector](https://github.com/effector/swc-plugin).

В новом форке `$search` равен `null`. При открытии списка без фильтра он
меняется на `''`, и пустая строка попадает в снимок. Если задать `''`
сразу, `serialize` может пропустить стор. Тогда в общем скоупе браузера
останется предыдущий поисковый запрос.

При вводе текста обновляется URL. Запрос уходит через 200 мс после
последнего изменения. В серверном форке `$queryServer` убирает эту задержку.

**`src/users.ts`**

<<< @/../examples/nextjs/src/users.ts

## Провайдеры и навигация

Корневой layout подключает [`@effector/next`](https://github.com/effector/next)
для всего дерева. Вложенный провайдер страницы переносит значения из нового
снимка в скоуп браузера. Экран читает их через `useUnit`, поэтому повторный
запрос при монтировании не нужен.

**`app/providers.tsx`**

<<< @/../examples/nextjs/app/providers.tsx

**`app/layout.tsx`**

<<< @/../examples/nextjs/app/layout.tsx

## Список

Серверный компонент берёт первое значение `q` и запускает `pageStarted`
в новом форке. Обработчиком эффекта в этом форке служит `findUsers`.
По [рекомендации Next.js для серверных компонентов](https://nextjs.org/docs/app/guides/backend-for-frontend#server-components)
он читает данные прямо из источника и работает на любом порту. В браузере
тот же запрос обращается к `/api/users`.

**`app/page.tsx`**

<<< @/../examples/nextjs/app/page.tsx

**`app/users-screen.tsx`**

<<< @/../examples/nextjs/app/users-screen.tsx

::: details Локальные данные и API браузера

**`src/db.ts`**

<<< @/../examples/nextjs/src/db.ts

**`app/api/users/route.ts`**

<<< @/../examples/nextjs/app/api/users/route.ts

**`app/api/users/[id]/route.ts`**

<<< @/../examples/nextjs/app/api/users/[id]/route.ts

:::

## Карточка пользователя

Проверьте ID до загрузки, а результат запроса прочитайте в том же форке
до сериализации. При сбое загрузки ошибку обработает ближайшая граница
ошибок. Если запрос завершился успешно, но записи нет, вызовите `notFound()`.

**`app/users/[id]/page.tsx`**

<<< @/../examples/nextjs/app/users/[id]/page.tsx

**`app/users/[id]/user-card.tsx`**

<<< @/../examples/nextjs/app/users/[id]/user-card.tsx

Снимок восстанавливает значения сторов. Чтобы повторный запуск мог взять
ответ из кэша, [перенесите кэш отдельно](/ru/recipes/ssr-and-testing#cache-transfer).
