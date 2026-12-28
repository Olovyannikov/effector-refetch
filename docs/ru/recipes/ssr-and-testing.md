# SSR и тесты

Примеры используют модель [`ssr.ts`](#изоляция-кэша-на-запрос-querycache)
ниже. В тесте подмените эффект внутри форка. Так можно проверить запрос
без сети и без глобальной подмены обработчика.

## Тестирование запроса

```ts
import { allSettled, fork } from 'effector';
import { expect, it } from 'vitest';
import { todosQuery } from './ssr.js';

it('loads todos in a test fork', async () => {
  const todos = [{ id: 1, title: 'Review' }];
  const scope = fork({ handlers: [[todosQuery.effect, () => todos]] });
  await allSettled(todosQuery.start, { scope, params: 7 });
  expect(scope.getState(todosQuery.$data)).toEqual(todos);
});
```

## SSR

Для каждого серверного запроса создайте отдельный `fork` и включите в нём `$queryServer`.
Настройка отключает поллинг и ограничивает ожидание закрытого барьера пятью секундами.
Клиент и соседние форки сохраняют свои настройки.

```ts
import { allSettled, fork, serialize } from 'effector';
import { $queryServer } from 'effector-refetch';
import { todosQuery } from './ssr.js';

const scope = fork({ values: [[$queryServer, true]] });
await allSettled(todosQuery.start, { scope, params: 7 });
const payload = JSON.stringify(serialize(scope));
const client = fork({ values: JSON.parse(payload) });
console.log(client.getState(todosQuery.$data));
```

Чтобы изменить лимит, передайте `[$queryServer, { barrierTimeout: 1500 }]` (в миллисекундах).
Когда время истекает, запрос завершается с ошибкой `isTimeoutError`. Барьер остаётся закрытым,
операция не отправляется. Для сетевого запроса задавайте `timeout` отдельно.
`allSettled` по-прежнему ждёт пользовательские эффекты, поэтому передавайте `AbortSignal` в транспорт.

### Идентификаторы операций {#operation-identity}

Задайте каждому запросу, мутации и бесконечной ленте уникальное непустое `name`.
Используйте одно и то же имя на сервере и клиенте. Тогда публичные сторы получат
стабильные ключи вида `er/profile/$data` даже при разном порядке создания операций
в сборках. Плагин Effector для этого не нужен.

```ts
import { createEffect } from 'effector';
import { createQuery } from 'effector-refetch';

const loadUserFx = createEffect((id: number) => ({ id }));
const profile = createQuery({ name: 'profile', effect: loadUserFx });
const author = createQuery({ name: 'author', effect: loadUserFx });
```

У двух запросов может быть общий эффект. Его `sid` и настройка `debug` не задают
идентификатор операции. Без имени `serialize(scope)` по-прежнему включает публичное
состояние в снимок. Восстановить его можно в другом форке с тем же экземпляром
операции. В другой сборке или после перезагрузки страницы анонимная операция
начнёт с исходного состояния. Служебные сторы и `$queryCache` в снимок не попадают.

При обновлении задайте имена операциям, которые раньше полагались на `sid` эффекта
или порядок создания. Удалите сохранённые снимки со старыми автоматическими ключами.
Ключи явно именованных операций сохранились.

### Что получает клиент

- При первой загрузке клиент начинает с `initial`. Во время повторного запроса он получает
  последнее завершённое состояние с его параметрами. Промежуточные ошибки и активные
  запросы остаются на сервере. При загрузке следующей страницы сохраняется загруженное окно.
- У бесконечных запросов `$initialError`, `$nextPageError` и `$previousPageError`
  восстанавливаются независимо от `$error`. Во время повтора в снимке остаётся ошибка
  последней завершённой загрузки в этом направлении. Её текст может попасть на клиент
  даже после успешной загрузки с другого конца ленты.
- Снимок ошибки может содержать публичные поля `name`, `message`, числовой `status`, строковый
  или числовой `code` и известные причины `timeout`, `parse`, `body`, `network`. Стек, `cause`, тело ответа
  и исходные данные валидации исключаются. Уберите секреты из текста ошибки до передачи.
  Клиент восстанавливает `Error`, `RequestError` и `ValidationError` с первым сообщением валидации.
  Для `MappingError` передаётся также этап `mapParams` или `mapData`.
- При конечном `staleAfter` клиент проверяет срок свежести при гидратации. При
  `refetchOnMount: true` свежие данные отображаются сразу, просроченные обновляются.
  Для явного `query.start` без повторного сетевого запроса передайте также кэш, как показано ниже.
- После обновления библиотеки отбросьте сохранённые снимки со старым форматом.
  Подключите клиентский форк через `<Provider value={client}>` в React или `EffectorScopePlugin` в Vue.

### Передача кэша запроса {#cache-transfer}

При `cache: true` каждый форк получает свой кэш. По умолчанию записи остаются в форке.
Чтобы клиент мог использовать все ключи запроса, включая загруженные через `prefetch`,
задайте одинаковое уникальное `name` на сервере и клиенте и включите `serialize`.

```ts
import { allSettled, fork, serialize } from 'effector';
import { $queryServer, createQuery } from 'effector-refetch';

const items = createQuery({
  name: 'items',
  handler: (id: number) => ({ id, label: 'item-' + id }),
  cache: { serialize: true, staleAfter: 30_000 },
});

const server = fork({ values: [[$queryServer, true]] });
await allSettled(items.prefetch, { scope: server, params: 1 });
await allSettled(items.prefetch, { scope: server, params: 2 });
const payload = JSON.stringify(serialize(server));

const client = fork({ values: JSON.parse(payload) });
await allSettled(items.start, { scope: client, params: 2 });
```

Пока с момента записи не прошло 30 секунд, клиент получит второй результат без вызова
`handler`. Возраст записи отсчитывается от исходного `storedAt`. При чтении восстановленной
записи запрос заново применяет `contract` и `validate`, затем выполняет `mapData`.

Вызов `cache(items, { serialize: true })` включает ту же опцию при настройке через оператор.
В снимок попадут **все ключи после маппинга параметров и исходные ответы до `mapData`**.
Проверьте, что они совместимы с JSON и их можно показывать клиенту. Например, токен из
`source` может попасть в ключ по умолчанию. Настройка `paramsSerialize` на ключи кэша не влияет.

### Изоляция кэша на запрос (`$queryCache`)

Явный `cache.adapter` нельзя совмещать с `cache.serialize: true`. Чтобы переопределить
хранилище для всего форка, передайте новый адаптер через **`$queryCache`** для каждого
входящего запроса. Его записи передаются отдельно через `dehydrate` и `hydrate`, даже если
у запроса включён `cache.serialize`.

Сохраните пример в `ssr.ts` и замените адрес API своим. Каждый клиент
получает отдельный адаптер в памяти. Вызовите `bootstrapOnClient` до монтирования
приложения. Свежесть записи отсчитывается от момента записи на сервере.

<<< @/../examples/ssr.ts

```ts
import { allSettled } from 'effector';
import { renderOnServer, bootstrapOnClient, todosQuery } from './ssr.js';

const payload = JSON.stringify(await renderOnServer(7));
const { scope } = await bootstrapOnClient(JSON.parse(payload));
await allSettled(todosQuery.start, { scope, params: 7 });
```

Передавайте клиенту только разрешённые для него ключи и исходные ответы.
Для `dehydrate` нужен адаптер с методом `dump()`, например `inMemoryCache`. Адаптеры
Web Storage сохраняют записи самостоятельно. При обновлении см. [миграцию ключей кэша](/ru/api/queries#миграция-ключеи-кэша).

### Хранение на клиенте

Для данных пользователя по умолчанию достаточно памяти форка. Если данные
должны пережить перезагрузку, разделяйте ключи по сессиям и очищайте их при
выходе. Стор `$data` доступен только для чтения. Для восстановления выберите
один из двух способов.

- **Слой кэша** — используйте `localStorageCache` / `sessionStorageCache` как адаптер. Кэш запроса
  переживает перезагрузку (а `version` инвалидирует старые данные).
- **Слой стора** — сохраняйте результат `serialize(scope)` и восстанавливайте его через `fork({ values })`.

Объявляйте запросы один раз вне обработчика HTTP-запроса. Для каждого пользователя создавайте
свой форк и адаптер кэша. Вызов `allSettled(query.cancel, { scope })` отменяет запросы только в этом форке.

[Пример SSR](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/ssr.ts)
