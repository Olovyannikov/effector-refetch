# Генерация запросов из OpenAPI с hey-api

Из описания OpenAPI можно сгенерировать типизированные запросы и мутации.
[Спецификация примера](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/openapi-pagination/openapi.json)
описывает каталог питомцев, два вида пагинации и добавление питомца через POST.
В ней указан демонстрационный адрес. Для реальных запросов укажите URL своего API.

## Установка

Плагин рассчитан на API [hey-api](https://heyapi.dev) ветки `0.82.x`.
Пример проверен с `0.82.5` и настройкой TypeScript `moduleResolution: "bundler"`.

```bash
npm i effector effector-refetch
npm i -D @hey-api/openapi-ts@0.82.5
```

Сохраните спецификацию в `openapi.json`, а правила выбора следующей страницы
в **`src/pagination.ts`**. Генератор очищает каталог вывода при каждом запуске.
Файлы, которые вы напишете вручную в `src/api`, могут исчезнуть при повторной генерации.

<<< @/../examples/openapi-pagination/src/pagination.ts

Сохраните конфигурацию в **`openapi-ts.config.ts`**. Путь `../pagination`
отсчитывается от сгенерированного файла `src/api/refetch.gen.ts`. Если нужны
только обычные запросы и мутации, замените вызов плагина на `effectorRefetch()`.

<<< @/../examples/openapi-pagination/openapi-ts.config.ts

```bash
npx openapi-ts
```

## Что генерируется

Рядом с `sdk.gen.ts` и `types.gen.ts` появится `refetch.gen.ts`.
Для этой спецификации он экспортирует следующие операции.

| HTTP                | Экспорты                                     |
| ------------------- | -------------------------------------------- |
| `GET /pets/{petId}` | `getPetByIdQuery`                            |
| `POST /pets`        | `addPetMutation`                             |
| `GET /pets`         | `listPetsQuery`, `listPetsInfiniteQuery`     |
| `GET /cursor-pets`  | `cursorPetsQuery`, `cursorPetsInfiniteQuery` |

Параметры имеют тип `Options<…Data>` из SDK. Схема ответа задаёт тип результата.
Сгенерированный `createRequestFx` передаёт сигнал отмены и выставляет
`throwOnError: true`. Отмена может прервать загрузку, а ошибки HTTP попадают
в `$error`. Имена берутся из ID операции. Вариант с пагинацией получает
суффикс `.infinite`. Подключайте операторы в своём файле за пределами `src/api`.

```ts
import { retry } from 'effector-refetch';
import { addPetMutation, getPetByIdQuery } from './src/api/refetch.gen';

retry(getPetByIdQuery, { times: 3 });

export async function addAndReadPet() {
  const pet = await addPetMutation.mutateAsync({ body: { id: 7, name: 'Bella' } });
  return getPetByIdQuery.startAsync({ path: { petId: pet.id } });
}
```

## Постраничные операции

Дождитесь первой страницы перед загрузкой следующей. `fetchNextAsync()`
возвращает обновлённый набор страниц или `null`, если следующей страницы
нет. Оставьте управление курсором сгенерированному коду и не указывайте
его в начальных параметрах.

```ts
import { listPetsInfiniteQuery } from './src/api/refetch.gen';

export async function loadPets() {
  const first = await listPetsInfiniteQuery.startAsync({ query: { limit: 20 } });
  const pages = (await listPetsInfiniteQuery.fetchNextAsync()) ?? first;
  return pages.flatMap((page) => page.items);
}
```

При параметре `page` первый запрос передаёт `1`, при `offset` и `start` — `0`.
Для остальных имён курсоров начальное значение равно `null`, и первый запрос
уходит без параметра. Правило читает `nextPage` или `nextCursor` из ответа
и возвращает `null` в конце списка. После изменения правила проверьте типы SDK.

## Опции

- Хук `isQuery` в hey-api определяет, что станет запросом, а что мутацией.
  `output` меняет имя файла, `exportFromIndex: true` добавляет экспорт из индекса.
- `infinite.match` выбирает операции. `pageParam` меняет имя параметра,
  который hey-api пометил как курсор. Для нестандартных имён задайте оба поля.
- `initialPageParam` задаёт начальное значение, `getPreviousPageParam` подключает
  правило для предыдущей страницы. Как и `getNextPageParam`, их можно настроить
  для каждой операции. `suffix` меняет суффикс экспорта (по умолчанию `InfiniteQuery`).

## Вместе с apicraft

Если вы используете [apicraft](https://github.com/siberiacancode/core/tree/main/packages/apicraft),
проверьте его версию hey-api. При отдельном запуске этого генератора выберите
собственный каталог вывода, чтобы инструменты не удаляли файлы друг друга.
