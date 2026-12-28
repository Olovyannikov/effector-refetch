# Инспекция и логирование запросов

В [devtools](/ru/api/devtools) можно посмотреть события на временной шкале.
Чтобы отследить запрос в коде, задайте ему имя и сохраните модель в `users.ts`.

<<< @/../examples/users.ts

## Инспекция юнитов Effector

Встроенная функция `inspect` показывает обновления в указанном форке. Фильтр
по типу юнита и имени запроса оставит в логе такие события, как `users.start` и `users.inspect.run`.
При `debug: true` без имени префиксом будет `query.`.

```ts
import { allSettled, fork } from 'effector';
import { inspect } from 'effector/inspect';
import { users } from './users.js';

const scope = fork();
const stop = inspect({
  scope,
  fn({ kind, name }) {
    if (kind === 'event' && name?.startsWith('users.')) console.debug(kind, name);
  },
});

try {
  await allSettled(users.start, { scope });
} finally {
  stop();
}
```

## Логирование одного запроса или мутации

По умолчанию `attachQueryLogger` слушает **все скоупы**. На сервере передайте
`scope` текущего запроса и отпишитесь при его завершении. Метка логгера задаётся
отдельно от имён юнитов. Обработчик опускает параметры и ошибки, поскольку они
могут содержать конфиденциальные данные.

```ts
import { allSettled, fork } from 'effector';
import { attachQueryLogger } from 'effector-refetch';
import { users } from './users.js';

const scope = fork();
const stop = attachQueryLogger(users, {
  scope,
  name: 'users',
  handler: ({ query, type, attempt, durationMs }) => {
    console.debug({ query, type, attempt, durationMs });
  },
});

try {
  await allSettled(users.start, { scope });
} finally {
  stop();
}
```

Обычный запрос оставляет в логе `start`, `run` и `done`. Также возможны `retry`,
`recovered`, `fail`, `aborted`, `cache-hit`, `cache-miss` и `cache-error`.
`durationMs` показывает время последней попытки конкретного запуска, даже если
два форка используют одинаковые параметры. При чтении из кэша без `run` замера нет.

Чтобы подключить события к `sample`, используйте [`query.inspect`](/ru/api/introspection).
