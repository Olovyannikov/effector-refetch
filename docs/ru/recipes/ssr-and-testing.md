# SSR и тесты

Поскольку под капотом query — обычный effector, `fork()` + `allSettled()` работают как
обычно — без специальных тестовых утилит.

## Тестирование запроса

```ts
import { fork, allSettled } from 'effector';

const scope = fork();
await allSettled(query.start, { scope, params: 1 });
expect(scope.getState(query.$data)).toEqual(/* ... */);
```

## SSR

Для каждого серверного запроса создайте отдельный `fork` и включите в нём `$queryServer`.
Настройка отключает поллинг и ограничивает ожидание закрытого барьера пятью секундами.
Клиент и соседние форки сохраняют свои настройки.

```ts
import { allSettled, fork, serialize } from 'effector';
import { $queryServer } from 'effector-refetch';

const scope = fork({ values: [[$queryServer, true]] });
await allSettled(query.start, { scope, params: req.params });
const payload = JSON.stringify(serialize(scope));

const client = fork({ values: JSON.parse(payload) });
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
- Снимок ошибки содержит только публичные поля `name`, `message`, числовой `status`, строковый
  или числовой `code` и известные причины `timeout`, `parse`, `body`. Стек, `cause`, тело ответа
  и исходные данные валидации исключаются. Уберите секреты из текста ошибки до передачи.
  Клиент восстанавливает `Error`, `RequestError` и `ValidationError`. Для последней остаётся первое сообщение.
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
import { createQuery } from 'effector-refetch';

const items = createQuery({
  name: 'items',
  handler: (id: number) => ({ id, label: 'item-' + id }),
  cache: { serialize: true, staleAfter: 30_000 },
});

const server = fork();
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

```ts
import { $queryCache, $queryServer, inMemoryCache, dehydrate, hydrate } from 'effector-refetch';

// сервер — один адаптер на HTTP-запрос
const cache = inMemoryCache();
const scope = fork({
  values: [
    [$queryServer, true],
    [$queryCache, cache],
  ],
});
await allSettled(todosQuery.start, { scope });
const payload = { values: serialize(scope), cache: dehydrate(cache) };

// клиент
const clientCache = inMemoryCache();
hydrate(clientCache, payload.cache); // storedAt сохраняется → staleAfter стареет корректно
const clientScope = fork({ values: payload.values }); // $data восстановлен — без мигания загрузки
await allSettled($queryCache, { scope: clientScope, params: clientCache }); // сторы вызываемы
// закэшированные ключи теперь дают хит вместо перезапроса
```

Для `dehydrate` нужен адаптер с методом `dump()`, например `inMemoryCache`. Адаптеры
Web Storage сохраняют записи самостоятельно. При обновлении см. [миграцию ключей кэша](/ru/api/queries#миграция-ключеи-кэша).

### Персист на клиенте

Два взаимодополняющих способа пережить перезагрузку в браузере:

- **Слой кэша** — используйте `localStorageCache` / `sessionStorageCache` как адаптер; кэш запроса
  переживает перезагрузку (а `version` инвалидирует старые данные).
- **Слой стора** — сохраняйте результат `serialize(scope)` и восстанавливайте его через `fork({ values })`.

Объявляйте запросы один раз вне обработчика HTTP-запроса. Для каждого пользователя создавайте
свой форк и адаптер кэша. Вызов `allSettled(query.cancel, { scope })` отменяет запросы только в этом форке.

[Пример SSR](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/ssr.ts)
