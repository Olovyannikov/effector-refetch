import { sample, type Effect, type Event } from 'effector';
import type { Caller } from '../types';

/**
 * The native Error. Resolved here at module scope, where the `Error` generic of the
 * interfaces below does not shadow it — a failing cache read throws whatever the
 * adapter throws, not the query's error type.
 */
type NativeError = Error;

// Each admitted execution owns one caller list across attempts. Associate its
// public payloads by identity without adding private fields to events or logs.
export const executionOf = new WeakMap<object, object>();

export function inspected<T extends object>(run: { callers?: Caller[] }, payload: T): T {
  if (run.callers) executionOf.set(payload, run.callers);
  return payload;
}

/**
 * Introspection subsystem: the lifecycle event stream consumed by the devtools
 * panels and `attachQueryLogger`. Pure leaf wiring — it samples core events into
 * dedicated `inspect.*` events and never feeds back into the request graph.
 *
 * Returns the events it creates; the caller assembles them with the public
 * `finished.*` / `aborted` events into the full `QueryInspect` object.
 */
export interface IntrospectionContext<Params, Error> {
  requested: Event<{ params: Params; mapped: unknown; fresh: boolean }>;
  // Done/Error generics are irrelevant here (used only as a clock for its params);
  // `any` avoids effector's invariant `use` check on the Effect's result type.
  runFx: Effect<
    {
      runId: number;
      params: Params;
      mapped: unknown;
      timeoutMs: number;
      attempts: number;
      swr: boolean;
      callers?: Caller[];
    },
    any,
    any
  >;
  cacheHit: Event<{ params: Params; result: unknown }>;
  lookupDone: Event<{ fresh: boolean; params: Params; entry: unknown }>;
  /** A cache READ that rejected — a flaky adapter, or a throwing `cache.key`. */
  lookupFail: Event<{
    params: { params: Params };
    error: NativeError;
  }>;
  scheduleRetry: Event<{
    runId: number;
    params: Params;
    mapped: unknown;
    error: Error;
    timeoutMs: number;
    attempts: number;
  }>;
  evName: (suffix: string) => string | undefined;
}

export function setupIntrospection<Params, Error>(ctx: IntrospectionContext<Params, Error>) {
  const { requested, runFx, cacheHit, lookupDone, lookupFail, scheduleRetry, evName } = ctx;

  const paramsOnly = ({ params }: { params: Params }) => ({ params });
  return {
    start: sample({ clock: requested, fn: paramsOnly, name: evName('inspect.start') }),
    run: sample({
      clock: runFx,
      fn: (run) => inspected(run, { params: run.params, attempt: run.attempts }),
      name: evName('inspect.run'),
    }),
    cacheHit: sample({ clock: cacheHit, fn: paramsOnly, name: evName('inspect.cacheHit') }),
    cacheMiss: sample({
      clock: lookupDone,
      filter: ({ fresh }) => !fresh,
      fn: paramsOnly,
      name: evName('inspect.cacheMiss'),
    }),
    // A failed cache read still proceeds as a miss. Report it separately.
    cacheError: sample({
      clock: lookupFail,
      fn: ({ params: req, error }) => ({ params: req.params, error }),
      name: evName('inspect.cacheError'),
    }),
    retry: sample({
      clock: scheduleRetry,
      fn: (s) => ({ params: s.params, attempt: s.attempts + 1, error: s.error }),
      name: evName('inspect.retry'),
    }),
  };
}
