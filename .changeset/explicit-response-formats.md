---
'effector-refetch': minor
---

Choose a success reader with `response.format` on `createJsonQuery` and `createJsonMutation`, or pass `{ format }` as the second argument to `createJsonRequestFx`. The new `text`, `blob` and `arrayBuffer` formats infer their result types, including `null` for HTTP 204 and 205. The default remains `json`. Request encoding, HTTP error handling and protection against replaying successful writes are unchanged.
