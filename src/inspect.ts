import { createWatch, type Scope, type Unit } from 'effector';
import { executionOf } from './engine/introspection';
import type { QueryInspect } from './types';

export type QueryLogType =
  | 'start'
  | 'run'
  | 'done'
  | 'recovered'
  | 'fail'
  | 'aborted'
  | 'cache-hit'
  | 'cache-miss'
  | 'cache-error'
  | 'retry';

export interface QueryLogEntry {
  query: string;
  type: QueryLogType;
  params?: unknown;
  attempt?: number;
  error?: unknown;
  /** Milliseconds from the last attempt of this execution to its `done`/`recovered`/`fail`. */
  durationMs?: number;
}

export interface QueryLoggerOptions {
  /** Label for the `query` field. Default: 'query'. */
  name?: string;
  /** Receives each entry. Default: console.log. */
  handler?: (entry: QueryLogEntry) => void;
  /** Clock, overridable in tests. Default: () => Date.now(). */
  now?: () => number;
  /**
   * Observe only this fork's events. Without it the logger is global — events
   * from every scope and the scope-less app land in the same log.
   */
  scope?: Scope;
}

/**
 * Subscribe to a query or mutation lifecycle and emit structured log entries
 * (start → run → done/recovered/fail/abort, plus cache hit/miss and retries) with
 * per-run duration. Returns an unsubscribe function.
 *
 * Each execution has its own timer, even for identical params in different
 * scopes. Retries restart the timer. Cache hits have no transport duration.
 *
 *   const stop = attachQueryLogger(todosQuery, { name: 'todos' });
 */
export function attachQueryLogger(
  { inspect }: { readonly inspect: QueryInspect<unknown, unknown, unknown> },
  options: QueryLoggerOptions = {},
): () => void {
  const {
    name = 'query',
    handler = (e) => console.log('[effector-refetch]', e),
    now = () => Date.now(),
    scope,
  } = options;

  const runAt = new WeakMap<object, number>();
  const watch = <T extends { params: unknown }>(
    unit: Unit<T>,
    type: QueryLogType,
    fields?: (event: T) => Partial<QueryLogEntry>,
  ) =>
    createWatch({
      unit,
      scope,
      fn: (event: T) => handler({ query: name, type, params: event.params, ...fields?.(event) }),
    });

  const duration = (event: object) => {
    const execution = executionOf.get(event);
    const at = execution && runAt.get(execution);
    return { durationMs: at == null ? undefined : now() - at };
  };
  const subs = [
    watch(inspect.start, 'start'),
    watch(inspect.run, 'run', (event) => {
      const execution = executionOf.get(event);
      if (execution) runAt.set(execution, now());
      return { attempt: event.attempt };
    }),
    watch(inspect.cacheHit, 'cache-hit'),
    watch(inspect.cacheMiss, 'cache-miss'),
    watch(inspect.cacheError, 'cache-error', ({ error }) => ({ error })),
    watch(inspect.retry, 'retry', ({ attempt, error }) => ({ attempt, error })),
    watch(inspect.done, 'done', duration),
    // Keep the raw recovery cause out of logs.
    watch(inspect.recovered, 'recovered', duration),
    watch(inspect.fail, 'fail', (event) => ({ error: event.error, ...duration(event) })),
    watch(inspect.aborted, 'aborted'),
  ];

  return () => subs.forEach((stop) => stop());
}
