# Infinite query: живой покедекс

PokeAPI возвращает ссылку на следующую страницу в поле `next`. Запрос берёт
смещение `offset` из этой ссылки. Загрузка останавливается, когда `next` равен
`null` или смещение не продвигается вперёд. Откройте вкладку **Code**, чтобы увидеть
функцию `createPokedex`, которую использует демо. Сохраните её в `pokedex.ts`.

<InfinitePokedexDemo>
<template #code>

<<< @/../examples/pokedex.ts

</template>
</InfinitePokedexDemo>

В интерфейсе запускайте `start()` при открытии списка, а `fetchNext()` по нажатию
кнопки, когда `$hasNextPage` равен `true`. Пока первая страница загружается, курсора
ещё нет. В скрипте дождитесь её через `startAsync()`.

```ts
import { createPokedex } from './pokedex.js';

const pokedex = createPokedex();
const first = await pokedex.startAsync();
const pages = (await pokedex.fetchNextAsync()) ?? first;
const names = pages.flatMap((page) => page.results.map((item) => item.name));
```

Если следующей страницы нет, `fetchNextAsync()` вернёт `null` без сетевого запроса.
При ошибке загрузки следующей страницы уже полученные данные остаются на экране.
Вызовите `pokedex.reset()`, когда список нужно очистить.

## Заметки

- **Void-параметры работают** — `start()` без аргументов; эффект получает
  `{ params: undefined, pageParam }`.
- **`$pages` накапливает** результаты страниц; рендерьте
  `pages.flatMap((p) => p.results)`.
- **Loading-флаги**: `$isInitialLoading` (страниц ещё нет — скелетон),
  `$isFetchingNextPage` / `$isFetchingPreviousPage` (какой конец списка грузится),
  `$isRefetching` (`refetchAll` перезагружает загруженное окно).
- **Двунаправленные списки**: задайте `getPreviousPageParam` и используйте
  `fetchPrevious` / `$hasPreviousPage`; `maxPages` ограничивает окно.
- В React/Vue/Solid те же юниты доступны через `useUnit(pokedex)` благодаря
  `@@unitShape` — см. [биндинги](/ru/api/bindings).

Запускаемый скрипт: [`examples/infinite-pokeapi.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/infinite-pokeapi.ts).
Полное API: [`createInfiniteQuery`](/ru/api/pagination#createinfinitequery).
