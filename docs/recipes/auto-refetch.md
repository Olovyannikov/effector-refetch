# Auto-refetch & polling

## Polling — `refetchInterval`

The timer starts when a call finishes. If a request takes two seconds and the
interval is five seconds, the next request starts seven seconds after the first.
Retries belong to the same call. The next poll uses `refresh` with the last
params and bypasses the cache.

If your query accepts both `null` and `undefined`, polling repeats the exact
input. For example, `start(null)` keeps polling the `null` key. Calling
`start(undefined)` switches to the `undefined` key. The public `$params` store
shows `null` in both cases.

```ts
import { createStore } from 'effector';
import { createQuery } from 'effector-refetch';

const $pollMs = createStore(5_000);
const stats = createQuery({ effect: fetchStatsFx, refetchInterval: $pollMs });
stats.start();
```

Use a positive delay up to `2_147_483_647` ms (about 24.9 days). Larger delays
can overflow the host timer and trigger a refresh every millisecond. The library
pauses polling for these values, zero, negative numbers and `NaN`. Manual calls
still work. When the store returns to a supported delay, an enabled query that
has already run resumes polling with its latest params.

Disabling the query also pauses polling. Each fork manages its own timer.
The timer runs outside Effector, so `allSettled` can finish between polls.
Once the fork settles, unbound events go to the root again. If another request
keeps the fork busy, polls and browser listeners share one wait for it to settle.
Use `scopeBind` for external callbacks that must target a particular fork.

`cancel` stops polling in that fork and keeps the last result. Changing the
interval or re-enabling the query alone leaves polling stopped. The next
accepted `start` or `refresh` can schedule a timer once it settles. This
includes refreshes from `keepFresh` or browser listeners, so dispose of
listeners when leaving a page. `reset` also clears the result and returns
the query to `initial`.

## On window focus / reconnect

These browser listeners refresh a query that has already run and is enabled.
Pass the fork that owns the query. Omit the second argument for an app without
scopes. Call `dispose` when the component unmounts.

```ts
import { refetchOnWindowFocus, refetchOnReconnect } from 'effector-refetch';

const stopFocus = refetchOnWindowFocus(userQuery, scope);
const stopReconnect = refetchOnReconnect(userQuery, scope);

export function dispose() {
  stopFocus();
  stopReconnect();
}
```

If two components subscribe to focus events for the same query and scope, one
focus event triggers one refresh. Each component can safely call its cleanup
function more than once. The last cleanup removes the listener without cancelling
an active request. Reconnect has its own listener. Separate browser events still
follow the query's concurrency policy.

Listeners dispatch each event immediately. While a request is waiting at a
barrier, the browser helpers share one wait for the scope to settle, even if
the user switches tabs many times.

Import the query and its refresh helpers from the same Effector runtime.
`refetchOnWindowFocus`, `refetchOnReconnect` and `keepFresh` throw
`Use one Effector runtime` during registration if the live query belongs to
another instance. Mixing `require` and `import` in one app can cause this even
with a single installed version. For SSR, pass the serialized snapshot and
create the query in the client build.

## Offline / network mode

Save this example as `stats-query.ts`. It polls a dashboard counter and uses
`null` to signal unavailable data after a failure. See
[retry and fallback](/recipes/error-handling#poll-recovery) for the timeline.

<<< @/../examples/stats-query.ts

A [network barrier](/recipes/auth-barrier) holds new requests while offline.
A waiting request stays pending until reconnect or cancellation. Losing the
connection does not stop a request already sent. Use `network.$online` to
display the current connection state.

```ts
import { fork, scopeBind } from 'effector';
import { createNetworkBarrier } from 'effector-refetch';
import { createStatsQuery } from './stats-query.js';

const scope = fork();
const network = createNetworkBarrier({ scope });
const stats = createStatsQuery(network);
const start = scopeBind(stats.start, { scope });
const cancel = scopeBind(stats.cancel, { scope });

start();

export function dispose() {
  cancel();
  network.stop();
}
```

Here the barrier releases waiting work on reconnect. A separate
`refetchOnReconnect` listener would request another refresh. On teardown,
cancel any waiting work before calling `network.stop()`, which only removes listeners.

Cache reads wait too. For data that may be shown offline, pass
`{ scope, allowOfflineCache: true }` to `createNetworkBarrier`. Cache misses
and background revalidation still wait for the connection.

## Refetch on source change — `keepFresh`

`keepFresh` reuses the query's last params when a store changes or an event fires.
It skips disabled queries and queries in the initial state.

```ts
import { createEvent } from 'effector';
import { keepFresh } from 'effector-refetch';

const profileUpdated = createEvent();
keepFresh(userQuery, { source: $locale, triggers: [profileUpdated] });
```

If a new locale must change the params, map the value to `userQuery.start`
with `sample` instead.

## Web-API triggers (`@withease/web-api`)

Pass the same lifecycle events to both trackers. Fire `setup` on mount and
`teardown` on unmount in the same scope. The tracker events can drive
`keepFresh` directly.

```ts
import { createEvent } from 'effector';
import { trackPageVisibility, trackNetworkStatus } from '@withease/web-api';
import { keepFresh } from 'effector-refetch';

export const setup = createEvent();
export const teardown = createEvent();
const page = trackPageVisibility({ setup, teardown });
const network = trackNetworkStatus({ setup, teardown });

keepFresh(dashboardQuery, { triggers: [page.visible, network.online] });
```

You can also pass `network.$online` to a query's `enabled` option.
A disabled query skips a call. A locked barrier keeps it waiting.

## Compose with patronum

Use [patronum](https://patronum.effector.dev/operators/) to debounce text input,
start and stop an interval, or throttle a refresh button. `keepFresh` uses the
last search term, so a tick before the first search does nothing.

```ts
import { createEvent } from 'effector';
import { keepFresh } from 'effector-refetch';
import { interval } from 'patronum/interval';
import { debounce } from 'patronum/debounce';
import { throttle } from 'patronum/throttle';

export const queryChanged = createEvent<string>();
export const pageOpened = createEvent();
export const pageClosed = createEvent();
export const refreshClicked = createEvent();

debounce({ source: queryChanged, timeout: 300, target: searchQuery.start });
const { tick } = interval({ timeout: 10_000, start: pageOpened, stop: pageClosed });
const refresh = throttle({ source: refreshClicked, timeout: 1000 });
keepFresh(searchQuery, { triggers: [tick, refresh] });
```

### Polling and SSR

Set [`$queryServer`](/recipes/ssr-and-testing#ssr) in each server fork to skip
the polling timer. The server barrier stays open even if the runtime exposes
a partial `navigator`. Replace the example URL with your API's absolute URL.

```ts
import { allSettled, fork } from 'effector';
import { $queryServer, createNetworkBarrier } from 'effector-refetch';
import { createStatsQuery } from './stats-query.js';

const stats = createStatsQuery(createNetworkBarrier(), 'https://example.org/api/stats');

export async function loadStats() {
  const scope = fork({ values: [[$queryServer, true]] });
  await allSettled(stats.start, { scope });
  return scope.getState(stats.$data);
}
```

`allSettled` waits for the current call, including any retry delay. The server
flag suppresses future polls. It leaves retry and fallback enabled.
