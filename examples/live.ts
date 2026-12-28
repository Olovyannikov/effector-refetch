import { createEffect, createEvent, createStore, sample, scopeBind } from 'effector';
import { createJsonQuery } from 'effector-refetch';

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCursor(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

// The server replays frames after the snapshot cursor in ascending order.
export function createFeed<T>(
  url: string,
  initial: T,
  valid: (value: unknown) => value is T,
  patch: (frame: Record<string, unknown>) => ((current: T) => T) | undefined,
  connect: (after: number, receive: (data: unknown) => void) => () => void,
) {
  const query = createJsonQuery({
    request: { url },
    concurrency: 'TAKE_LATEST',
    cache: false,
    response: {
      contract: {
        parse(data) {
          if (!record(data) || !isCursor(data.cursor) || !valid(data.value))
            throw new Error('Invalid snapshot');
          return { cursor: data.cursor, value: data.value };
        },
      },
    },
  });
  const changed = createEvent<(current: T) => T>();
  const $view = createStore(initial, { serialize: 'ignore' })
    .on(query.finished.done, (_, { result }) => result.value)
    .on(changed, (current, apply) => apply(current))
    .reset(query.reset);

  const openFx = createEffect((cursor: number) => {
    const apply = scopeBind(changed, { safe: true });
    let last = cursor;
    let active = true;
    const close = connect(cursor, (data) => {
      if (!active || typeof data !== 'string') return;
      let frame: unknown;
      try {
        frame = JSON.parse(data);
      } catch {
        return;
      }
      if (!record(frame) || !isCursor(frame.cursor) || frame.cursor <= last) return;
      const update = patch(frame);
      if (update) {
        last = frame.cursor;
        apply(update);
      }
    });
    return () => {
      active = false;
      close();
    };
  });
  const closeFx = createEffect((stop: (() => void) | null) => stop?.());
  const $stop = createStore<(() => void) | null>(null, { serialize: 'ignore' })
    .on(openFx.doneData, (_, stop) => stop)
    .reset(closeFx);
  sample({ clock: [query.started, query.reset], source: $stop, target: closeFx });
  sample({ clock: query.finished.done, fn: ({ result }) => result.cursor, target: openFx });
  return { query, $view };
}
