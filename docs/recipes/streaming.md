# Streaming with SSE and WebSocket

Load the snapshot with a query and keep a separate store for the live view.
If you start both transports at once, a late HTTP response can overwrite
messages already on screen.

## Hand off from HTTP to a stream

These examples require **server replay**. The snapshot includes a numeric
`cursor`. After the query succeeds, the client connects with `?after=10`
for cursor 10. The server sends every later message in cursor order, including
changes made while the HTTP response was in transit. Without replay, this
sequence can miss changes. Use a server-supported way to resync.

Save the shared helper below as `live.ts`. It validates the snapshot, ignores
invalid messages and skips cursors it has already applied. It binds callbacks
before leaving the fork and keeps the connection cleanup function out of
serialized state.

<<< @/../examples/live.ts

## Server-Sent Events

Save this module as `sse.ts`. For example, `GET /api/notices` returns

```json
{ "cursor": 10, "value": [{ "id": 1, "text": "First" }] }
```

Send `{"cursor":11,"event":"created","notice":{"id":2,"text":"New"}}`
or `{"cursor":12,"event":"deleted","id":1}` in the SSE `data` field.
Use the default `message` event. Read `$notices` for the live list.

<<< @/../examples/sse.ts

## WebSocket

Save this module as `websocket.ts` and replace the socket URL with your own.
For an HTTP snapshot of `{"cursor":20,"value":{"ABC":10}}`, the next text
frame might be

```json
{ "cursor": 21, "type": "tick", "payload": { "symbol": "ABC", "value": 12 } }
```

A `snapshot` frame replaces the price map. A `tick` changes one symbol.
Use `$prices` for live values and `$connected` for the socket status.

<<< @/../examples/websocket.ts

## Start and stop

Mount once per browser scope. Call the returned function on unmount.
`reset` cancels a pending snapshot, closes an active connection and clears the
view. A new start closes the previous connection and requests a fresh snapshot.

```ts
import { scopeBind, type Scope } from 'effector';
import { noticesQuery } from './sse.js';
import { pricesQuery } from './websocket.js';

export function mountFeeds(scope: Scope) {
  const closeNotices = scopeBind(noticesQuery.reset, { scope });
  const closePrices = scopeBind(pricesQuery.reset, { scope });
  scopeBind(noticesQuery.start, { scope })();
  scopeBind(pricesQuery.start, { scope })();
  return () => {
    closeNotices();
    closePrices();
  };
}
```

The HTTP query's `$error` only describes loading the snapshot. Handle stream
errors separately. For SSE reconnects, have the server honor `Last-Event-ID`
or replay from the original cursor. To reconnect the WebSocket, start the
query again. This example leaves automatic backoff to the application.
