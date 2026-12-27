# GraphQL

Для каждого GraphQL-документа создайте эффект через [`createRequestFx`](/ru/api/http).
Эффект принимает переменные операции и отправляет `POST` с полями `query` и `variables`.
Сигнал отмены передаётся в `fetch`.

## Переиспользуемая фабрика клиента

<<< @/../examples/graphql-client.ts

Сохраните эту функцию в `graphql-client.ts`. При неуспешном HTTP-ответе
`RequestError` сохраняет статус, даже если сервер вернул текст вместо JSON.
При успешном HTTP-ответе клиент отклоняет весь результат, если массив `errors`
не пуст. Частичные данные не попадают в кэш. В этом случае `error.kind` равен
`'request'`, а список ошибок доступен в `error.data`.

Клиент требует объект `data`, но отдельное поле может быть `null`, например
`{ "data": { "country": null } }`. Тип `Data` описывает ожидаемые поля без проверки
их значений во время выполнения.

## Query

```ts
import { createQuery } from 'effector-refetch';
import { graphql } from './graphql-client.js';

type Country = { code: string; name: string; emoji: string };

const getCountriesFx = graphql<{ countries: Country[] }, { continent: string }>(
  'https://countries.trevorblades.com/',
  `
    query Countries($continent: String!) {
      countries(filter: { continent: { eq: $continent } }) {
        code
        name
        emoji
      }
    }
  `,
);

const countriesQuery = createQuery({ effect: getCountriesFx, cache: { staleAfter: 60_000 } });

countriesQuery.start({ continent: 'EU' });
```

## Попробуйте вживую

Нажмите на код страны. `mapData` извлекает `country`, а `cache: true` позволяет
повторно открыть страну без запроса. При быстрых переключениях `TAKE_LATEST`
оставляет активным последний запрос. Вкладка **Code** показывает код демо.

<GraphqlCountriesDemo>
<template #code>

<<< @/../examples/country-query.ts

</template>
</GraphqlCountriesDemo>

## Mutation

Для примера предполагается, что ваше приложение принимает `addReview` по адресу
`/graphql`. Замените адрес и документ на свои. Автоматический повтор записи отключён,
поскольку после сбоя связи повторный запрос может добавить второй отзыв.

```ts
import { createMutation } from 'effector-refetch';
import { graphql } from './graphql-client.js';

const addReviewFx = graphql<{ addReview: { id: string } }, { code: string; stars: number }>(
  '/graphql',
  `
    mutation AddReview($code: ID!, $stars: Int!) {
      addReview(code: $code, stars: $stars) {
        id
      }
    }
  `,
);

const addReviewMutation = createMutation({ effect: addReviewFx });

addReviewMutation.start({ code: 'EU', stars: 5 });
```

Поскольку переменные _и есть_ параметры эффекта, [`connectQuery`](/ru/api/queries) и
[`combineQueries`](/ru/api/queries) композируют GraphQL-операции так же, как REST.

Рабочий пример: [`examples/graphql.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/graphql.ts).
