import { type EventCallable } from 'effector';
import { attachToAbortSignal, createInfiniteQuery } from 'effector-refetch';

const feed = createInfiniteQuery<string, number, string>({
  handler: ({ params }) => params,
  initialPageParam: 0,
  getNextPageParam: () => null,
});
const cancel: EventCallable<void> = feed['@@unitShape']().cancel;
attachToAbortSignal({ signal: new AbortController().signal, target: cancel });
feed.cancel();
// @ts-expect-error cancellation covers the entire feed in this scope
feed.cancel('filter');
