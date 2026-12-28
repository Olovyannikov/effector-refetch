# OpenAPI codegen with hey-api

Generate typed queries and mutations from your OpenAPI document. The
[example specification](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/openapi-pagination/openapi.json)
defines a pet directory, two ways to page through it and a POST operation.
It uses a placeholder host. Set the server URL to your API before making requests.

## Setup

Use the `0.82.x` plugin API of [hey-api](https://heyapi.dev). The recipe is
tested with `0.82.5` and TypeScript's `moduleResolution: "bundler"`.

```bash
npm i effector effector-refetch
npm i -D @hey-api/openapi-ts@0.82.5
```

Save the spec as `openapi.json`. Put the rules for reading the next page
in **`src/pagination.ts`**. The generator cleans its output directory on
each run. Files you write in `src/api` can disappear the next time you generate.

<<< @/../examples/openapi-pagination/src/pagination.ts

Save this as **`openapi-ts.config.ts`**. The import path `../pagination`
is relative to the generated `src/api/refetch.gen.ts`. If you only need
ordinary queries and mutations, replace the plugin call with `effectorRefetch()`.

<<< @/../examples/openapi-pagination/openapi-ts.config.ts

```bash
npx openapi-ts
```

## What gets generated

The plugin adds `refetch.gen.ts` alongside `sdk.gen.ts` and `types.gen.ts`.
For this spec, the exports are

| HTTP                | Exports                                      |
| ------------------- | -------------------------------------------- |
| `GET /pets/{petId}` | `getPetByIdQuery`                            |
| `POST /pets`        | `addPetMutation`                             |
| `GET /pets`         | `listPetsQuery`, `listPetsInfiniteQuery`     |
| `GET /cursor-pets`  | `cursorPetsQuery`, `cursorPetsInfiniteQuery` |

Params use the SDK's `Options<…Data>`. The response schema determines the
result type. Each generated `createRequestFx` forwards the signal and sets
`throwOnError: true`, so cancelling can stop the fetch and HTTP errors reach
`$error`. Names come from the operation ID, with `.infinite` for the paginated
variant. Compose operators in your own file outside `src/api`.

```ts
import { retry } from 'effector-refetch';
import { addPetMutation, getPetByIdQuery } from './src/api/refetch.gen';

retry(getPetByIdQuery, { times: 3 });

export async function addAndReadPet() {
  const pet = await addPetMutation.mutateAsync({ body: { id: 7, name: 'Bella' } });
  return getPetByIdQuery.startAsync({ path: { petId: pet.id } });
}
```

## Paginated operations

Wait for the first page before asking for the next one. `fetchNextAsync()`
returns the updated window, or `null` if there is no next page. Keep the
cursor out of the initial params so the generated code can manage it.

```ts
import { listPetsInfiniteQuery } from './src/api/refetch.gen';

export async function loadPets() {
  const first = await listPetsInfiniteQuery.startAsync({ query: { limit: 20 } });
  const pages = (await listPetsInfiniteQuery.fetchNextAsync()) ?? first;
  return pages.flatMap((page) => page.items);
}
```

For `page` the first request uses `1`. For `offset` and `start` it uses `0`.
Other cursor names start at `null`, which omits the parameter on the first
request. The rule reads `nextPage` or `nextCursor` from the response and
returns `null` to stop. Type-check the generated SDK after changing the rule.

## Options

- hey-api's `isQuery` hook selects queries and mutations. Set `output` to
  change the file name and `exportFromIndex: true` to re-export the units.
- `infinite.match` filters operations. `pageParam` overrides the query parameter
  flagged by hey-api. Use both for custom cursor names.
- `initialPageParam` sets the first value. `getPreviousPageParam` imports
  a backward rule. Like `getNextPageParam`, these can vary per operation.
  `suffix` changes the export suffix (default `InfiniteQuery`).

## With apicraft

If you use [apicraft](https://github.com/siberiacancode/core/tree/main/packages/apicraft),
check the hey-api version it uses. When running this generator separately,
choose a dedicated output directory so neither tool clears the other's files.
