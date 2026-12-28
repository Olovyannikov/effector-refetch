# File uploads with FormData

Build a new `FormData` for each POST and pass the mutation's `signal` to the
transport. Leave `Content-Type` unset so the browser adds the multipart
boundary. Repeating `append('tags', …)` sends one field per tag.

## Upload with fetch

Save this module as `upload.ts`. The endpoint must return a 2xx status and
JSON such as `{"url":"/files/avatar.png"}`. Check the status before reading
the body because `fetch` can resolve even for HTTP 413.

<<< @/../examples/upload.ts

```ts
import { createUpload } from './upload.js';

export const upload = createUpload('/api/upload');

export function submit(file: File) {
  upload.mutate({ file, name: file.name, tags: ['avatar', 'profile'] });
}
```

Call `submit` from a file picker in a scope-less app. Inside a fork, bind
`upload.mutate` and `upload.cancel` with `useUnit` or `scopeBind`. Use
`$pending` for a spinner and `$error` for the [request error](/api/http).
Only invalidate the gallery on `upload.finished.done`.

Mutations default to zero retries. A lost response can mean the server
already stored the file. Before enabling retries, arrange for the server to
deduplicate attempts using the same idempotency key. Cancellation stops
the client transfer and cannot undo a write already accepted by the server.

## Upload progress

For a single progress bar, save this alternative as `upload-progress.ts` next
to `upload.ts`. `TAKE_LATEST` cancels the previous upload in this scope when a
new file is selected. Use separate progress stores for independent transfers.

<<< @/../examples/upload-progress.ts

Read `$uploadProgress` as a fraction from 0 to 1. It resets on a new start,
completion, cancellation or reset. `scopeBind` keeps browser callbacks in the
initiating fork. The abort handler rejects the promise so `allSettled` can
finish. Parse JSON after awaiting the load event so a parse exception rejects
the effect too.

Run [`npx tsx examples/form-data.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/form-data.ts) to send a small generated text file to an echo service.
