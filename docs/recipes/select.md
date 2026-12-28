# Selecting slices

A row in a user list only needs one name. Subscribe to that name with
`useStoreMap` in React and Vue or `createMemo` in Solid. Updating another row
can run the selector again without rendering the component. Use `mapData` when **every** consumer needs the same transformation.

## Select a name by ID

Save the model as `users.ts`. The query starts with `null` and a user can later
disappear from the list. Return `null` in both cases. React’s `useStoreMap` can
skip `undefined` updates and leave the previous name on screen.

<<< @/../examples/users.ts

## React

Call `useUserName(id)` in a component. Including `id` in `keys` makes the hook
select the new row when the prop changes, even if the list stays the same.

<<< @/../examples/react-user-name.ts

## Solid

Call `const name = useUserName(() => props.id)` in the component and read
`name()` in JSX. The memo tracks both the query data and the ID.

<<< @/../examples/solid-user-name.ts

## Vue

Call `const name = useUserName(() => props.id)` in `setup`. Read `name.value`
in script or `name` in the template. The derived store gives `useStoreMap` an
array from the first render, including while the query is empty or reset.

<<< @/../examples/vue-user-name.ts

## Outside a component

For a fixed selection, create a derived store once at module scope.

```ts
import { users, userName } from './users.js';

const adminId = 1;
export const $adminName = users.$data.map((rows) => userName(rows, adminId));
```
