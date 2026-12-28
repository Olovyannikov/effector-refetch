# Интроспекция

## Эффект операции

`query.effect` и `mutation.effect` возвращают тот же эффект Effector, который вы
передали при создании операции. Если вы указали `handler` или использовали
`createJsonQuery` или `createJsonMutation`, поле содержит созданный библиотекой эффект.

В тесте можно подменить обработчик в одном скоупе. Здесь `mapParams` преобразует
строку `'007'` в число `7` для эффекта. В `inspect.done` попадут исходная строка
и результат после `mapData`.

```ts
import { allSettled, createEffect, createWatch, fork } from 'effector';
import { createQuery } from 'effector-refetch';

const loadFx = createEffect(async (id: number) => ({ id, name: 'Ada' }));
const user = createQuery({
  effect: loadFx,
  mapParams: (key: string) => Number(key),
  mapData: ({ result }) => result.name,
});

const scope = fork({ handlers: [[user.effect, (id: number) => ({ id, name: 'user-' + id })]] });
const stop = createWatch({ unit: user.inspect.done, scope, fn: console.log });
await allSettled(user.start, { scope, params: '007' });
// { params: '007', result: 'user-7' }
stop();
```

Прямой вызов `effect` обходит барьер, кэш, ретраи и обновление состояния операции.
Для обычного запуска используйте `start` или `mutate`.

## Поток событий жизненного цикла

`query.inspect` и `mutation.inspect` содержат события Effector. `run` срабатывает на
каждой попытке, начиная с нулевой. `done`, `fail` и `aborted` ссылаются на те же
события, что `finished.done`, `finished.fail` и `aborted` у операции.
Чтобы связать вызов с его исходом по `runId`, используйте
[`started` и `settled`](/ru/api/queries#run-lifecycle). Это особенно полезно,
когда несколько вызовов делят один запрос.

| событие                  | данные                              |
| ------------------------ | ----------------------------------- |
| `start`                  | `{ params }`                        |
| `run`                    | `{ params, attempt }`               |
| `done`                   | `{ params, result }`                |
| `recovered`              | `{ params, result, originalError }` |
| `fail`                   | `{ params, error }`                 |
| `aborted`                | `{ params, reason }`                |
| `cacheHit` / `cacheMiss` | `{ params }`                        |
| `cacheError`             | `{ params, error }`                 |
| `retry`                  | `{ params, attempt, error }`        |

События кэша относятся к запросам. Если чтение кэша завершилось ошибкой,
`cacheError` передаёт ошибку адаптера. Запрос продолжает работу как при промахе кэша.

`query.inspect.recovered` и `query.finished.recovered` — одно событие.
Исходная ошибка может содержать приватные данные. `attachQueryLogger` записывает
тип `recovered` и длительность без исходной ошибки.

## Метки для DevTools

Передайте `name: 'todos'`, чтобы видеть в инспекторе `todos.start`, `todos.$data`
и `todos.inspect.run`. Без `name` можно включить `debug: true` для меток `query.*`.

## attachQueryLogger

Передайте запрос или мутацию, чтобы записывать события и время выполнения.

```ts
import { attachQueryLogger } from 'effector-refetch';

const stopLogging = attachQueryLogger(user, { name: 'user', scope });
await allSettled(user.start, { scope, params: '007' });
// → { query: 'user', type: 'run', params, attempt: 0 }
//   { query: 'user', type: 'done', params, durationMs: 42 }
stopLogging(); // отписаться
```

Параметр `handler` позволяет отправлять записи в свой логгер. Укажите `scope`,
чтобы получать события одного форка. По умолчанию логгер слушает все форки
и вызовы вне скоупа. Через `now` можно подменить часы в тестах.

Логгер измеряет `durationMs` от последнего `run` до `done`, `recovered` или `fail`
того же запуска. Одновременные запуски с одинаковыми параметрами имеют отдельные
таймеры. Если ответ пришёл из кэша без `run`, длительность не определена.
Чтобы учесть ожидание и все повторы каждого вызова, сопоставляйте `started`
и `settled` по `runId` в одном скоупе.
