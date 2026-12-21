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

```ts
const scope = fork();
await allSettled(query.start, { scope, params: req.params });
const html = renderToString(/* app */, scope);
const serialized = serialize(scope); // effector serialize — $data / $status / …
```

Биндинги учитывают scope: React через `<Provider value={scope}>`, Vue через
`EffectorScopePlugin({ scope })`.

### Изоляция кэша на запрос (`$queryCache`)

Для `cache: true` каждый форк получает собственный кэш. Чтобы передать записи с сервера
на клиент или переопределить адаптеры запросов, создайте новый адаптер для каждого входящего
запроса и передайте его через **`$queryCache`**.

```ts
import { $queryCache, inMemoryCache, dehydrate, hydrate } from 'effector-refetch';

// сервер — один адаптер на HTTP-запрос
const cache = inMemoryCache();
const scope = fork({ values: [[$queryCache, cache]] });
await allSettled(todosQuery.start, { scope });
const payload = { values: serialize(scope), cache: dehydrate(cache) };

// клиент
const clientCache = inMemoryCache();
hydrate(clientCache, payload.cache); // storedAt сохраняется → staleAfter стареет корректно
const clientScope = fork({ values: payload.values }); // $data восстановлен — без мигания загрузки
await allSettled($queryCache, { scope: clientScope, params: clientCache }); // сторы вызываемы
// закэшированные ключи теперь дают хит вместо перезапроса
```

Для `serialize(scope)` плагин Effector не требуется. Публичные сторы имеют явные sid
(`er/<name>/$data`), а внутренние сторы и `$queryCache` исключены из сериализации.
Дайте каждому запросу уникальное стабильное `name`, одинаковое на сервере и клиенте.
Анонимные запросы получают временные идентификаторы кэша.

Для `dehydrate` нужен адаптер с методом `dump()`, например `inMemoryCache`. Адаптеры
Web Storage сохраняют записи самостоятельно. При обновлении см. [миграцию ключей кэша](/ru/api/queries#миграция-ключеи-кэша).

### Персист на клиенте

Два взаимодополняющих способа пережить перезагрузку в браузере:

- **Слой кэша** — используйте `localStorageCache` / `sessionStorageCache` как адаптер; кэш запроса
  переживает перезагрузку (а `version` инвалидирует старые данные).
- **Слой стора** — персистите `$data` напрямую через [`effector-storage`](https://github.com/yumauri/effector-storage):

  ```ts
  import { persist } from 'effector-storage/local';
  persist({ store: todosQuery.$data as StoreWritable<Todo[] | null>, key: 'todos:data' });
  ```

  (`$data` в публичном типе read-only, но писабельный в рантайме — кастуйте для `persist`.)

Полный рабочий поток: [`examples/ssr.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/ssr.ts).

## Заметки

- Sourced-конфиг (`Store` для `concurrency` / `retry.times` / `cache.staleAfter` / `enabled`)
  **fork-корректен** — каждый scope видит своё значение.
- Если несколько форков используют один экземпляр адаптера, его записи будут общими.
- In-flight `AbortController`-ы отслеживаются на **инстанс** query; не шарьте один инстанс
  между конкурентными SSR-запросами, если ещё и вызываете `cancel`.
