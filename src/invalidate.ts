import { createEffect, createEvent, is, merge, sample, type Effect, type Event } from 'effector';
import { configOf } from './engine/config';
import type { Mutation, Query } from './types';

type AnyQuery = Query<any, any, any, any>;

export interface InvalidationPolicy {
  /** Clear all cached keys (default) or only the key of the displayed record. */
  keys?: 'all' | 'current';
  /** Set false to mark visible data stale and wait for the next read. */
  revalidate?: boolean;
}

export type InvalidateTagPayload = string | string[] | (InvalidationPolicy & { tags: string | string[] });

/** Invalidate matching queries in the calling scope. Strings and arrays use the default policy. */
export const invalidateTag = createEvent<InvalidateTagPayload>('invalidateTag');

/** @internal Resolve tag shorthand and check membership once per target. */
export function tagPolicy(
  payload: InvalidateTagPayload,
  tags: readonly string[],
): InvalidationPolicy | undefined {
  const request = typeof payload === 'string' || Array.isArray(payload) ? { tags: payload } : payload;
  const list = Array.isArray(request.tags) ? request.tags : [request.tags];
  return list.some((tag) => tags.includes(tag)) ? request : undefined;
}

/** @internal Dispatch after synchronous edits from the same clock have entered the effect queue. */
export function wireInvalidation<P>(
  query: AnyQuery,
  clock: Event<P>,
  select: (payload: P) => InvalidationPolicy | undefined,
) {
  const invalidateFx = createEffect(configOf(query).invalidate);
  const selected = clock.filterMap((payload) => {
    try {
      return select(payload);
    } catch {
      // A throwing predicate must not prevent other targets from updating.
      return undefined;
    }
  });
  sample({ clock: selected, target: invalidateFx });
}

/** @internal Wire a query's tags to the shared invalidation policy. */
export function wireTagInvalidation(query: AnyQuery, tags: readonly string[]): void {
  wireInvalidation(query, invalidateTag, (payload) => tagPolicy(payload, tags));
}

type Trigger = AnyQuery | Mutation<any, any, any, any> | Event<any> | Effect<any, any, any>;

function toEvent(trigger: Trigger): Event<any> {
  if (trigger && typeof trigger === 'object' && 'finished' in trigger) {
    // Query or Mutation -> fire on successful completion
    return (trigger as { finished: { done: Event<any> } }).finished.done;
  }
  if (is.effect(trigger)) return trigger.done;
  if (is.event(trigger)) return trigger;
  throw new TypeError('invalidate: `on` must be a Query, Mutation, Event or Effect');
}

export interface InvalidateConfig extends InvalidationPolicy {
  /** What triggers invalidation: a Mutation/Query (its success), an Event or an Effect. */
  on: Trigger | Trigger[];
  /** Query or queries whose cache entries should be invalidated. */
  refetch: AnyQuery | AnyQuery[];
  /** Optionally gate on the trigger payload (e.g. mutation `{ params, result }`). */
  filter?: (payload: any) => boolean;
}

/**
 * Invalidate queries when something succeeds, typically a mutation.
 *
 *   invalidate({ on: createTodoMutation, refetch: todosQuery });
 *
 * By default this clears all keys, including prefetched entries, and
 * revalidates the last input only for queries that have run.
 */
export function invalidate(config: InvalidateConfig): void {
  const triggers = (Array.isArray(config.on) ? config.on : [config.on]).map(toEvent);
  const queries = Array.isArray(config.refetch) ? config.refetch : [config.refetch];
  if (triggers.length === 0 || queries.length === 0) return; // nothing to wire (parity with keepFresh)
  const clock = triggers.length === 1 ? triggers[0] : merge(triggers);
  const { filter, keys, revalidate } = config;
  for (const query of queries) {
    wireInvalidation(query, clock, (payload) =>
      !filter || filter(payload) ? { keys, revalidate } : undefined,
    );
  }
}
