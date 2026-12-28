# Обработка ошибок

Ошибка одной попытки ещё не определяет исход вызова. Запрос может повторить
попытку или показать резервные данные. Для итоговой ошибки используйте
`finished.fail`, а для наблюдения за каждым вызовом — `settled`.

## Чтение ошибки

```ts
import { createQuery } from 'effector-refetch';

const userQuery = createQuery({ effect: fetchUserFx });

userQuery.$error; // Store<Error | null>
userQuery.$status; // 'initial' | 'pending' | 'done' | 'fail'
userQuery.finished.fail; // Event<{ params; error }>
```

В React хук возвращает значения. Например, можно показать сообщение об ошибке.

```tsx
import { useQuery } from 'effector-refetch/react';

function UserError() {
  const { error, isFail } = useQuery(userQuery);
  return isFail ? <p role="alert">{error?.message}</p> : null;
}
```

Во Vue вызовите `useQuery` в `setup`. В JavaScript читайте значения через `.value`.

```ts
import { computed } from 'vue';
import { useQuery } from 'effector-refetch/vue';

const { error, isFail } = useQuery(userQuery);
const message = computed(() => (isFail.value ? error.value?.message : null));
```

## Нормализация через `mapError`

Верните из `mapError` ошибку в удобной для интерфейса форме. TypeScript выведет её тип
для запросов, мутаций, HTTP-хелперов и пагинации. В `params` приходят публичные параметры,
даже когда `mapParams` меняет аргумент эффекта.

```ts
import { createJsonQuery, isHttpError, type ErrorOf } from 'effector-refetch';

const userQuery = createJsonQuery({
  request: { url: (id: number) => `/users/${id}` },
  mapError: ({ error, params }) => ({
    code: isHttpError(error) ? error.status : 0,
    message: isHttpError(error, 404) ? 'Пользователь не найден' : 'Запрос не выполнен',
    userId: params,
  }),
});

type UserFailure = ErrorOf<typeof userQuery>;
// { code: number; message: string; userId: number }
```

Одно и то же значение попадает в `$error`, ветку ошибки в `$state`, события
`finished.fail`, `inspect.fail`, `settled` со статусом `fail` и в отклонённые промисы
`startAsync` или `mutateAsync`. Отменённые вызовы по-прежнему получают `AbortError`.
При пагинации преобразование действует для ошибок страниц, сторов по направлениям
и `refetchAll`.

Эффект, `retry.filter` и `fallback` работают с исходной ошибкой. При каждом запланированном
повторе `inspect.retry` получает преобразованное значение, даже если промежуточные
ошибки скрыты в `$error`. При тихом фоновом обновлении наблюдатели и асинхронные
вызовы получают преобразованную ошибку, а на экране остаётся успешный результат.

Используйте чистую синхронную функцию. В `mapError` могут попасть ошибки валидации
и исключения из `mapParams` или `mapData`. Проверяйте вид ошибки перед чтением
HTTP-полей. Если функция бросит исключение или вернёт `undefined`, библиотека
передаст вызывающему коду исходную ошибку.

При SSR передаются только поддерживаемые поля ошибки. Пользовательские поля вроде
`userId` остаются локальными. После гидратации используйте `$errorParams` для получения
параметров неудачного запроса. Удаляйте конфиденциальные данные из сообщений об ошибках.

## Ошибки преобразования {#mapping-errors}

Если исключение возникло в `mapParams`, эффект не запускается. В `mapData` результат
уже получен, в том числе из кэша или через `fallback`. В обоих случаях `mapError`
получает `MappingError`. Запрос завершается без повторной попытки. Успешная запись
на сервере не дублируется.

```ts
import { isMappingError } from 'effector-refetch';

function describeFailure(error: unknown) {
  if (!isMappingError(error)) return 'Ошибка запроса';
  return error.stage === 'mapParams' ? 'Проверьте параметры' : 'Не удалось отобразить результат';
}
```

**Миграция.** Если раньше вы сравнивали ошибку с исходным объектом по ссылке,
после проверки `isMappingError` сравнивайте с `error.cause`. У этого поля тип `unknown`.
Оно доступно только локально. При SSR сохраняются этап и сообщение. Удаляйте
конфиденциальные данные из сообщения в `mapError`. Проверка работает и внутри
`mapError`, даже если у эффекта более узкий тип ошибки.

Если не удалось преобразовать устаревшие данные из кэша, запрос ждёт ответа сервера.
Даже при тихом обновлении итог определяет этот ответ. Ошибка в `mapParams` прерывает
явное чтение, запись и удаление из кэша. При `prefetch` такой ключ пропускается.

## Типизированные транспортные ошибки

По умолчанию `createRequestFx` приводит ошибки к типу [`RequestError`](/ru/api/http).
У HTTP-ошибки есть `status`. В случае с `fetch` проверяйте `res.ok` сами.
`createJsonRequestFx` делает это за вас и читает заголовок `Retry-After`.

```ts
import { createRequestFx, RequestError } from 'effector-refetch';

const fetchUserFx = createRequestFx(async (id: number, { signal }) => {
  const res = await fetch(`/api/users/${id}`, { signal });
  if (!res.ok) throw new RequestError(`HTTP ${res.status}`, { status: res.status, data: await res.text() });
  return res.json();
});
```

Если клиент сам отклоняет промис при HTTP-ошибке, передайте ему сигнал запроса.
Для обработки ошибок вне эффекта используйте `normalizeRequestError`.

```ts
import axios from 'axios';
import { createRequestFx } from 'effector-refetch';

const fetchUserFx = createRequestFx(async (id: number, { signal }) => {
  const response = await axios.get(`/api/users/${id}`, { signal });
  return response.data;
});
```

## Type guards

Вместо `instanceof` + кастов к `.status` сужайте ошибки встроенными guard'ами:

```ts
import { isRequestError, isHttpError, isTimeoutError, isValidationError } from 'effector-refetch';

const message = (e: unknown) => {
  if (isHttpError(e, 401)) return 'Войдите в аккаунт';
  if (isHttpError(e, (s) => s >= 500)) return 'Ошибка сервера — повторите';
  if (isTimeoutError(e)) return 'Таймаут';
  if (isValidationError(e)) return `Плохие данные: ${e.validationErrors.join(', ')}`;
  if (isRequestError(e)) return e.message;
  return 'Неизвестная ошибка';
};
```

- `isHttpError(e, status?)` — `RequestError` со `status`; передайте код (`404`) или предикат
  (`(s) => s >= 500`).
- `isTimeoutError(e)` — запуск, прерванный по [`timeout`](/ru/api/queries).
- `isValidationError(e)` — провал [контракта / `validate`](/ru/api/http) (сужает к `.validationErrors`).
- `isRequestError(e)` — любая нормализованная транспортная ошибка.

## Что ретраить

Обычно достаточно числа повторов. [Стандартный фильтр](/ru/api/operators#retry) уже
пропускает временные HTTP-ошибки. Если для конкретного запроса нужно повторять
только ответы 429 и 503, замените фильтр. `Retry-After` продолжит действовать.

```ts
import { createJsonQuery, isHttpError } from 'effector-refetch';

const query = createJsonQuery({
  request: { url: (id: number) => `/api/users/${id}` },
  retry: {
    times: 3,
    delay: (attempt) => 2 ** (attempt - 1) * 200,
    filter: ({ error }) => isHttpError(error, 429) || isHttpError(error, 503),
  },
});
```

Ошибка [валидации](/ru/api/http) завершает чтение, пока вы явно не разрешите
повтор через `filter`, например с помощью `isValidationError(error)`.

## Повторные попытки и fallback {#poll-recovery}

В [примере со счётчиком](/ru/recipes/auto-refetch) на один опрос приходится
не более двух попыток. Поле `times` задаёт число повторов после первой попытки.

1. Сервер отвечает `429` с заголовком `Retry-After: 2`. Запрос ждёт две секунды,
   хотя локальная задержка равна 500 мс. `$pending` остаётся `true`.
2. Повторная попытка получает `503`. Срабатывает `fallback`. В `$data` попадает
   `{ visitors: null }`, `$status` становится `'done'`, а `$recovered` — `true`.
   Резервный результат не попадает в кэш.
3. Через пять секунд после этого опрос повторяется. Успешный ответ заменяет
   резервные данные и сбрасывает `$recovered`.

При восстановлении `startAsync` возвращает резервный результат. Событие
`finished.recovered` содержит исходную ошибку в `originalError`.
События `finished.done` и `finished.fail` для этого вызова не срабатывают.

## Глобальная реакция

`finished.fail` — обычное событие effector: засемплите его в тост, логгер или Sentry:

```ts
import { sample } from 'effector';

sample({
  clock: [userQuery.finished.fail, todosQuery.finished.fail],
  fn: ({ error }) => (error instanceof Error ? error.message : 'Request failed'),
  target: showToastFx,
});
```

Если запросы созданы [фабрикой](/ru/recipes/defaults), соберите события через
`api.queries.map((query) => query.finished.fail)` после создания запросов.
Позже добавленные запросы в этот массив автоматически не попадут.

## 401 → обновление токена → повтор

Если сервер вернул 401, [барьер](/ru/recipes/auth-barrier) может задержать новые
запросы на время обновления токена. Для повтора уже упавшего запроса явно
разрешите 401 в `retry.filter` и ограничьте число попыток.

Рабочие формы ошибок: [`examples/graphql.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/graphql.ts)
(GraphQL `errors` → `RequestError`) и [страница HTTP](/ru/api/http).
