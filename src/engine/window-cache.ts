import { createEvent, createStore, merge, sample, type Event, type Store } from 'effector';
import { stableStringify } from '../utils';

// Use the same public record identity as optimistic layers. Void params
// are normalized to null by the feed's public params store.
function windowKey(params: unknown) {
  try {
    return stableStringify(params ?? null);
  } catch {
    return undefined;
  }
}

export function createWindowCache<State>(capacity: number) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) return;
  const clear = createEvent<void>();
  const evict = createEvent<{ key: unknown; namespace?: symbol }>();
  const remove = createEvent<{ key: unknown }>();
  const save = createEvent<{ key: string; state: State }>();
  const $entries = createStore(new Map<string, State>(), { serialize: 'ignore' })
    .reset(clear)
    .on([evict, remove], (entries, { key }) => {
      if (typeof key !== 'string' || !entries.has(key)) return entries;
      const next = new Map(entries);
      next.delete(key);
      return next;
    })
    .on(save, (entries, { key, state }) => {
      const next = new Map(entries);
      next.delete(key);
      next.set(key, state);
      if (next.size > capacity) next.delete(next.keys().next().value!);
      return next;
    });
  return {
    clear,
    evict,
    // Called synchronously in the worker graph after admission and barrier waits.
    read(params: unknown) {
      const key = windowKey(params);
      return key === undefined ? undefined : $entries.getState().get(key);
    },
    connect(options: {
      params: Store<unknown>;
      window: Store<State>;
      reset: Event<void>;
      invalidateCurrent: Event<unknown>[];
      begin: Event<unknown>[];
      complete: Event<unknown>[];
      reload: Event<unknown>;
      reloaded: Event<unknown>;
    }) {
      sample({ clock: options.reset, target: clear });
      sample({
        clock: options.invalidateCurrent,
        source: options.params,
        fn: (params) => ({ key: windowKey(params) }),
        target: remove,
      });
      // Appending to a stale window cannot make the rest of it fresh again.
      // Only a new selection, warm-up or full refresh can start a cacheable chain.
      const removed = sample({
        clock: evict,
        source: options.params,
        filter: (params, { key }) => key === windowKey(params),
      });
      const invalidated = merge([clear, removed, ...options.invalidateCurrent]);
      const $refreshValid = createStore(false, { serialize: 'ignore' })
        .on(options.reload, () => true)
        .reset(invalidated);
      const refreshed = sample({ clock: options.reloaded, filter: $refreshValid });
      const $valid = createStore(true, { serialize: 'ignore' })
        .on(invalidated, () => false)
        .on([...options.begin, refreshed], () => true);
      const completed = sample({
        clock: [...options.complete, refreshed],
        source: { state: options.window, params: options.params },
        filter: $valid,
      });
      sample({
        clock: completed.filterMap(({ params, state }) => {
          const key = windowKey(params);
          if (key !== undefined) return { key, state };
        }),
        target: save,
      });
    },
  };
}
