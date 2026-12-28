import { createEvent, is, sample, type EventCallable, type Store, type Unit } from 'effector';
import { definedOptions } from './defaults';
import { wireInvalidation, type InvalidationPolicy } from './invalidate';
import { createQuery } from './create-query';
import { createMutation } from './create-mutation';
import {
  createJsonQuery,
  createJsonMutation,
  type CreateJsonQueryConfig,
  type CreateJsonMutationConfig,
} from './json-query';
import type {
  CacheConfig,
  ConcurrencyStrategy,
  CreateMutationConfig,
  CreateMutationHandlerConfig,
  CreateQueryConfig,
  CreateQueryHandlerConfig,
  Mutation,
  Query,
  RetryConfig,
} from './types';
import type { Barrier } from './barrier';

interface SharedPolicy {
  concurrency?: ConcurrencyStrategy | Store<ConcurrencyStrategy>;
  debug?: boolean;
  barrier?: Barrier;
}

interface QueryOnlyOptions {
  /** Query-only. Configure retries explicitly on each mutation. */
  retry?: number | RetryConfig<any>;
  cache?: boolean | CacheConfig<any>;
  refetchInterval?: number | Store<number>;
  structuralSharing?: boolean;
  enabled?: Store<boolean>;
}

/** Group settings and defaults for operations created by a factory. */
export interface QueryFactoryDefaults extends SharedPolicy, QueryOnlyOptions {
  /** Overrides flat defaults for regular and JSON queries. */
  read?: SharedPolicy & QueryOnlyOptions;
  /** Overrides shared defaults for mutations. Configure retries explicitly on each mutation. */
  write?: SharedPolicy & { [K in keyof QueryOnlyOptions]?: never };
  /** Reset all reads on an event, store update or effect call. Use effect.done to require success. */
  resetOn?: Unit<unknown> | readonly Unit<unknown>[];
}

/** Payload for a factory's group invalidation. */
export interface InvalidatePayload extends InvalidationPolicy {
  /** Only invalidate queries for which this returns true (receives the query object). */
  predicate?: (query: Query<any, any, any, any>) => boolean;
}

export interface QueryFactory {
  createQuery: typeof createQuery;
  createMutation: typeof createMutation;
  createJsonQuery: typeof createJsonQuery;
  createJsonMutation: typeof createJsonMutation;
  /** Invalidate all matching queries and revalidate those that have run by default. */
  invalidate: EventCallable<InvalidatePayload | void>;
  /**
   * Cancel the in-flight runs of every query this factory created. Scope-correct, so in
   * SSR it cancels that request's runs and no others — pair it with `attachToAbortSignal`
   * to hang a loader's abort on it.
   *
   * No predicate, unlike `invalidate`: cancelling an idle query is already a no-op, so
   * "cancel all" costs nothing, and narrowing is just `someQuery.cancel()`. Staying
   * `EventCallable<void>` is also what lets `allSettled(cancel, { scope })` and
   * `attachToAbortSignal` accept it. Mutations are not registered and are unaffected.
   */
  cancel: EventCallable<void>;
  /** Reset this factory's queries in the calling scope and purge their cache namespaces. Mutations are unaffected. */
  reset: EventCallable<void>;
  /** Queries created by this factory. */
  queries: ReadonlyArray<Query<any, any, any, any>>;
  defaults: QueryFactoryDefaults;
}

/**
 * Share defaults across regular and JSON operations. Per-call options
 * override the defaults. This is the effector-flavored alternative to a global
 * `QueryClient` — e.g. make every query poll, or retry, by default:
 *
 *   const { createQuery } = createQueryFactory({ refetchInterval: 30_000, retry: 2 });
 *   const todos = createQuery({ effect: fetchTodosFx }); // polls + retries by default
 */
export function createQueryFactory(defaults: QueryFactoryDefaults = {}): QueryFactory {
  // Keep the shared barrier when an optional policy value is undefined.
  function sharedOptions(policy?: SharedPolicy): SharedPolicy {
    return {
      concurrency: policy?.concurrency ?? defaults.concurrency,
      debug: policy?.debug ?? defaults.debug,
      barrier: policy?.barrier ?? defaults.barrier,
    };
  }

  // Even untyped callers must opt into retries per mutation.
  const mutationDefaults = sharedOptions(defaults.write);

  const invalidate = createEvent<InvalidatePayload | void>();
  const cancel = createEvent<void>();
  const reset = createEvent<void>();
  const registry: Array<Query<any, any, any, any>> = [];

  // Wire the factory event once so manual and automatic resets always share the same scope and targets.
  const { resetOn } = defaults;
  if (resetOn) {
    const clocks = is.unit(resetOn) ? [resetOn] : [...new Set(resetOn)];
    if (clocks.length) sample({ clock: clocks, fn: () => undefined, target: reset });
  }

  function register<Q extends Query<any, any, any, any>>(query: Q): Q {
    registry.push(query);
    wireInvalidation(query, invalidate, (payload) =>
      payload && payload.predicate && !payload.predicate(query) ? undefined : payload || {},
    );
    // group cancellation: unlike invalidate this needs neither state nor a predicate —
    // a cancel on an idle query is already a no-op
    sample({ clock: cancel, target: query.cancel });
    // Idle queries can still own prefetched or seeded cache entries.
    sample({ clock: reset, target: [query.reset, query.__.purgeFx] });
    return query;
  }

  function readOptions<T extends object>(config: T) {
    const { read } = defaults;
    return {
      // Preserve the existing flat config passed through to regular queries.
      ...defaults,
      ...sharedOptions(read),
      retry: read?.retry ?? defaults.retry,
      cache: read?.cache ?? defaults.cache,
      refetchInterval: read?.refetchInterval ?? defaults.refetchInterval,
      structuralSharing: read?.structuralSharing ?? defaults.structuralSharing,
      enabled: read?.enabled ?? defaults.enabled,
      ...definedOptions(config),
    };
  }

  function factoryQuery<Params, Result, Error = unknown, Mapped = Result>(
    config:
      | CreateQueryConfig<Params, Result, Error, Mapped>
      | CreateQueryHandlerConfig<Params, Result, Error, Mapped>,
  ): Query<Params, Result, Error, Mapped> {
    // branch so each call hits the matching createQuery overload with full type
    // checking (a factory config is structurally a subset of a query config)
    const query =
      'effect' in config
        ? createQuery<Params, Result, Error, Mapped>(readOptions(config))
        : createQuery<Params, Result, Error, Mapped>(readOptions(config));
    return register(query);
  }

  function factoryMutation<Params, Result, Error = unknown, Mapped = Result>(
    config:
      | CreateMutationConfig<Params, Result, Error, Mapped>
      | CreateMutationHandlerConfig<Params, Result, Error, Mapped>,
  ): Mutation<Params, Result, Error, Mapped> {
    return 'effect' in config
      ? createMutation<Params, Result, Error, Mapped>({ ...mutationDefaults, ...definedOptions(config) })
      : createMutation<Params, Result, Error, Mapped>({ ...mutationDefaults, ...definedOptions(config) });
  }

  function factoryJsonQuery<P, R, M, E>(config: CreateJsonQueryConfig<P, R, M, R, E>) {
    return register(createJsonQuery<P, R, M, E>(readOptions(config)));
  }

  function factoryJsonMutation<P, R, M, E>(config: CreateJsonMutationConfig<P, R, M, R, E>) {
    return createJsonMutation<P, R, M, E>({ ...mutationDefaults, ...definedOptions(config) });
  }

  return {
    createQuery: factoryQuery as typeof createQuery,
    createMutation: factoryMutation as typeof createMutation,
    createJsonQuery: factoryJsonQuery as typeof createJsonQuery,
    createJsonMutation: factoryJsonMutation as typeof createJsonMutation,
    invalidate,
    cancel,
    reset,
    queries: registry,
    defaults,
  };
}
