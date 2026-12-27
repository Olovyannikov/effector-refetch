# GraphQL

Use [`createRequestFx`](/api/http) to build one effect per GraphQL document. It takes
the operation variables, sends a `POST` with `query` and `variables`, and passes the
abort signal to `fetch`.

## A reusable client factory

<<< @/../examples/graphql-client.ts

Save this function in `graphql-client.ts`. A failed HTTP response keeps its status in
`RequestError` even if the body is plain text. On HTTP success, this client rejects
the entire result when `errors` is nonempty. Partial data stays out of the cache.
The error has `kind: 'request'` and exposes the list of GraphQL errors in `error.data`.

The client requires a `data` object. Individual fields can be null, as in
`{ "data": { "country": null } }`. The `Data` type describes the expected fields
without validating them at runtime.

## A query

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

## Try it live

Pick a country. `mapData` selects `country` and `cache: true` serves repeated picks
without a request. When you switch quickly, `TAKE_LATEST` keeps the last request
active. Open **Code** for the demo implementation.

<GraphqlCountriesDemo>
<template #code>

<<< @/../examples/country-query.ts

</template>
</GraphqlCountriesDemo>

## A mutation

This example assumes your application accepts `addReview` at `/graphql`. Replace
the endpoint and document with your own. The mutation uses no automatic retries
because replaying a write after a lost response could create a second review.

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

Because variables _are_ the effect's params, [`connectQuery`](/api/queries) and
[`combineQueries`](/api/queries) compose GraphQL operations just like REST ones.

Runnable: [`examples/graphql.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/graphql.ts).
