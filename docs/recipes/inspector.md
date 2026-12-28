# Inspecting and logging queries

Use [devtools](/api/devtools) for a visual timeline. To trace a request in code,
give the query a name and save the model as `users.ts`.

<<< @/../examples/users.ts

## Inspect Effector units

Effector's built-in `inspect` reports updates in the specified fork. Filter by
event kind and query name to see `users.start` and `users.inspect.run`.
With `debug: true` and no name, the prefix is `query.`.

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

## Log one query or mutation

`attachQueryLogger` observes **all scopes** by default. On a server, pass the
request's `scope` and unsubscribe when it finishes. The logger label is separate
from the query's unit names. This handler omits params and errors, which can
contain sensitive data.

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

A typical request logs `start`, `run` and `done`. Other entries include `retry`,
`recovered`, `fail`, `aborted`, `cache-hit`, `cache-miss` and `cache-error`.
`durationMs` measures the last attempt of that execution, even when two forks
use identical params. A cache hit without a run has no duration.

To wire lifecycle events into `sample`, see [`query.inspect`](/api/introspection).
