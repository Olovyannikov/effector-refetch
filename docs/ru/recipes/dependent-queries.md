# Зависимые запросы

Используйте [`connectQuery`](/ru/api/queries), когда одному запросу нужен результат
другого. Например, ответ с данными персонажа содержит URL его родной локации.
Когда пользователь выбирает другого персонажа, предыдущая локация может ещё загружаться.

## Один источник

Сохраните модель в файле `character-queries.ts`. У каждого запроса свой сигнал
отмены, который `createJsonRequestFx` передаёт в `fetch`.

<<< @/../examples/character-queries.ts

`connectQuery` реагирует на `characterQuery.finished.done`. Функция `fn` получает
`{ result, params }` и возвращает `{ params }` для зависимого запроса. Свежий ответ
из кэша тоже запускает эту цепочку. При подстановке резервного значения через
`fallback` срабатывает `finished.recovered`, и цепочка останавливается.

## Гейт через `filter`

Пустой URL означает, что локация неизвестна. Если `filter` вернул `false`, новый
запрос пропускается. Предыдущий запрос всё ещё может завершиться, а его данные
могут остаться на экране. В этой модели `originQuery` обслуживает только выбранного
персонажа, поэтому при начале загрузки другого персонажа мы сбрасываем `originQuery`.

Например, выберите персонажа A, а пока загружается его локация, выберите B.
Сброс сразу отменит запрос локации A. Если у B локация неизвестна, поле останется
пустым. При повторном выборе A запросы смогут взять свежие ответы из кэша.

```ts
import { allSettled, fork } from 'effector';
import { characterQuery, originQuery } from './character-queries.js';

const scope = fork();
await allSettled(characterQuery.start, { scope, params: 1 });
console.log(scope.getState(originQuery.$data));
```

`allSettled` дождётся и зависимого запроса в этом скоупе. Если дождаться только
`characterQuery.startAsync(1)`, вы получите персонажа, а локация может ещё
загружаться. Чтобы при уходе со страницы отменить обе загрузки,
[свяжите сигнал загрузчика с обоими запросами](/ru/recipes/cancellation#мост-для-внешнего-abortsignal-ssr-лоадеры).

## Несколько источников

Если нужны несколько результатов, передайте объект запросов. При каждом
`finished.done` цель запускается, только если все источники завершились успешно
и ни один из них не использует `fallback`. У каждого источника есть свой
`result` и `params`, с которыми получен этот результат.

```ts
import { connectQuery } from 'effector-refetch';

connectQuery({
  source: { user: userQuery, settings: settingsQuery },
  fn: ({ user, settings }) => ({ params: { id: user.result.id, theme: settings.result.theme } }),
  target: dashboardQuery,
});
```

## `connectQuery` vs `combineQueries`

Используйте `connectQuery` для запуска зависимого запроса.
[`combineQueries`](/ru/api/queries) позволяет читать общие `$data`, `$pending` и
`$errors` независимых запросов.

Запустите [пример с персонажем](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/rick-and-morty.ts)
командой `npx tsx examples/rick-and-morty.ts`.
