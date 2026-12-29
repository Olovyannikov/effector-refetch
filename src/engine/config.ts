import type { InvalidationPolicy } from '../invalidate';
import type { RetryPolicy } from './retry';
import type {
  scopeBind,
  EventCallable,
  EventPayload,
  EffectParams,
  EffectResult,
  Event,
  Store,
} from 'effector';
import type { stableStringify } from '../utils';
import type { createEntryStore } from './cache';
import type { bindExternal } from './dispatch';
import type { Barrier } from '../barrier';
import type { CacheAdapter, ConcurrencyStrategy, Mutation, ParamsOf, Query, QueryStatus } from '../types';

// Setup is shared. Resolve store values only inside the active Effector scope.
export interface EngineConfig<P, R, E, EP = P> {
  readonly $replay: Store<P>;
  readonly settled: { owner: Store<P>; status: Store<QueryStatus>; error: Store<unknown> };
  readonly scopeBind: typeof scopeBind;
  readonly bindExternal: typeof bindExternal;
  readonly stringify: typeof stableStringify;
  readonly name?: string;
  readonly invalidate: (policy: InvalidationPolicy) => void;
  $expiry?: Store<boolean | number>;
  mount?: EventCallable<true | 'always'>;
  browser?: {
    fired: EventCallable<void>;
    scopes: WeakMap<object, { focus: number; online: number; fire: () => void }>;
  };
  readonly $record: Store<{ mapped: unknown; key?: string } | null>;
  strategy?: ConcurrencyStrategy | Store<ConcurrencyStrategy>;
  /** A private worker can admit parallel page loads without changing how starts compete. */
  parallel?: (params: P) => boolean;
  laneKey?: ((params: P) => string) | null;
  retry?: RetryPolicy<E>;
  cache?: {
    adapter?: CacheAdapter;
    $selected?: Store<string | null>;
    local?: ReturnType<typeof createEntryStore>;
    prefix: string;
    staleAfter?: number | Store<number>;
    purge?: Event<void>;
    key: (params: EP) => string;
    swr: boolean;
    swrSilent: boolean;
    dedupe?: boolean;
    fillOnAbort: boolean;
  } | null;
  timeout?: number | Store<number>;
  debounce?: number | Store<number>;
  validate?: (result: unknown, params: P) => string[] | null;
  fallback?: ((ctx: { error: E; params: P }) => R) | null;
  barrier?: Barrier | null;
}

// Queries and their mutation wrappers share __. A non-enumerable symbol
// lets ESM and CJS operators find the same config without a global registry of queries.
const configKey = Symbol.for('effector-refetch/config/1');

export function withConfig<T extends object>(internals: T, config: object): T {
  return Object.defineProperty(internals, configKey, { value: config });
}

export type ConfigurableOperation = Query<any, any, any, any> | Mutation<any, any, any, any>;
// Retry and fallback see failures before mapError, including failed validation.
export type AttemptError<Q extends ConfigurableOperation> = EventPayload<
  Q['finished']['recovered']
>['originalError'];
type ConfigOf<Q extends ConfigurableOperation> = EngineConfig<
  ParamsOf<Q>,
  EffectResult<Q['effect']>,
  AttemptError<Q>,
  EffectParams<Q['effect']>
>;

export function configOf<Q extends ConfigurableOperation>(operation: Q): ConfigOf<Q> {
  return (operation.__ as unknown as { [configKey]: ConfigOf<Q> })[configKey];
}

// Each runtime tracks its own active fork. Compare the query's marker with
// the caller's scopeBind before wiring units or registering external listeners.
export function checkedConfig(query: Query<any, any, any, any, any, any, any>, bind: typeof scopeBind) {
  const config = configOf(query);
  if (config?.scopeBind !== bind) throw new Error('Use one Effector runtime');
  return config;
}
