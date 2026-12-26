import type { ParserContract } from './validation';
import { is } from 'effector';
import { createBaseQuery, type WorkerOptions } from './base-query';
import { wireTagInvalidation } from './invalidate';
import { configOf } from './engine/config';
import { cache, concurrency, debounce, fallback, retry, timeout } from './operators';
import type {
  CreateQueryConfig,
  CreateQueryConfigWithInitial,
  CreateQueryConfigWithInitialMapped,
  CreateQueryHandlerConfig,
  CreateQueryHandlerConfigWithInitial,
  CreateQueryHandlerConfigWithInitialMapped,
  CreateQueryMappedConfig,
  QueryOutput,
  QuerySource,
  WithMappedHandler,
} from './types';

// A stored config bypasses excess property checks. Keep incompatible mappings
// from falling through to an overload that would expose the handler input on start.
type Unmapped = { mapParams?: never };
type MappedInput<Config, EP, R> = (Config & { handler?: never }) | WithMappedHandler<Config, EP, R>;

type QueryDefinition<P, R, E, M, MappedError> =
  | CreateQueryConfig<P, R, E, M, R, MappedError>
  | CreateQueryHandlerConfig<P, R, E, M, R, MappedError>
  | MappedInput<
      CreateQueryMappedConfig<P, unknown, QuerySource | undefined, R, E, M, R, MappedError>,
      unknown,
      R
    >;

interface MappedWithInitialAndMapData<
  P,
  EP,
  S extends QuerySource | undefined,
  R,
  E,
  M,
  MappedError,
> extends CreateQueryMappedConfig<P, EP, S, R, E, M, R, MappedError> {
  initialData: M;
  mapData: (ctx: { result: R; params: P }) => M;
}

interface MappedWithInitial<
  P,
  EP,
  S extends QuerySource | undefined,
  R,
  E,
  MappedError,
> extends CreateQueryMappedConfig<P, EP, S, R, E, R, R, MappedError> {
  initialData: R;
  mapData?: undefined;
}

type ParsedQuery<P, R, E, T, M, MappedError> = (
  | CreateQueryConfig<P, R, E, M, T, MappedError>
  | CreateQueryHandlerConfig<P, R, E, M, T, MappedError>
) &
  Unmapped & { contract: ParserContract<T> };
interface ParsedMapped<
  P,
  EP,
  S extends QuerySource | undefined,
  R,
  E,
  T,
  M,
  MappedError,
> extends CreateQueryMappedConfig<P, EP, S, R, E, M, T, MappedError> {
  contract: ParserContract<T>;
}
interface ParsedMappedInitial<
  P,
  EP,
  S extends QuerySource | undefined,
  R,
  E,
  T,
  M,
  MappedError,
> extends ParsedMapped<P, EP, S, R, E, T, M, MappedError> {
  initialData: M;
  mapData: (ctx: { result: T; params: P }) => M;
}

// Like createInfiniteQuery, resolve inline createEffect calls before contextual
// typing of callbacks. This first candidate cannot match a real effect, but
// keeps the config keys available for editor completion.
export function createQuery(
  config: QueryDefinition<unknown, unknown, unknown, unknown, unknown> & { effect: never },
): never;

/**
 * Inline options use the same operators as standalone configuration.
 * Stores are read in the active scope.
 *
 * With `mapParams` (+ optional `source` stores, read fork-correctly), public
 * params are mapped into the effect's params before every run — the
 * `attach({ source, mapParams })` idiom that also works for abortable
 * (`createRequestFx`) effects. The cache key is computed from the mapped params.
 */
// Match mapParams first so mapData sees the public params even when source
// needs contextual typing. With initialData the store keeps Mapped exactly.
// Dedicated interfaces (not `& { initialData }` intersections) keep the
// context-sensitive `mapData` inference intact, and the mapData/no-mapData split
// gives `Mapped` the right inference candidates: a bare `initialData: null` types
// against `Result` instead of collapsing the store type to `null`.
export function createQuery<
  P,
  EP,
  R,
  T,
  E = unknown,
  M = T,
  S extends QuerySource | undefined = undefined,
  MappedError = E,
>(
  config: MappedInput<ParsedMappedInitial<P, EP, S, R, E, T, M, MappedError>, EP, R>,
): QueryOutput<P, R, E, M, MappedError, M, EP>;
export function createQuery<
  P,
  EP,
  R,
  T,
  E = unknown,
  M = T,
  S extends QuerySource | undefined = undefined,
  MappedError = E,
>(
  config: MappedInput<ParsedMapped<P, EP, S, R, E, T, M, MappedError> & { initialData: NoInfer<M> }, EP, R>,
): QueryOutput<P, R, E, M, MappedError, M, EP>;
export function createQuery<
  P,
  EP,
  R,
  T,
  E = unknown,
  M = T,
  S extends QuerySource | undefined = undefined,
  MappedError = E,
>(
  config: MappedInput<ParsedMapped<P, EP, S, R, E, T, M, MappedError>, EP, R>,
): QueryOutput<P, R, E, M, MappedError, M | null, EP>;
export function createQuery<P, R, T, E = unknown, M = T, MappedError = E>(
  config: ParsedQuery<P, R, E, T, M, MappedError> & {
    initialData: M;
    mapData: (ctx: { result: T; params: P }) => M;
  },
): QueryOutput<P, R, E, M, MappedError, M>;
export function createQuery<P, R, T, E = unknown, M = T, MappedError = E>(
  config: ParsedQuery<P, R, E, T, M, MappedError> & { initialData: NoInfer<M> },
): QueryOutput<P, R, E, M, MappedError, M>;
export function createQuery<P, R, T, E = unknown, M = T, MappedError = E>(
  config: ParsedQuery<P, R, E, T, M, MappedError>,
): QueryOutput<P, R, E, M, MappedError>;
export function createQuery<
  Params,
  EffectParams,
  Result,
  Error = unknown,
  Mapped = Result,
  Src extends QuerySource | undefined = undefined,
  MappedError = Error,
>(
  config: MappedInput<
    MappedWithInitialAndMapData<Params, EffectParams, Src, Result, Error, Mapped, MappedError>,
    EffectParams,
    Result
  >,
): QueryOutput<Params, Result, Error, Mapped, MappedError, Mapped, EffectParams>;
export function createQuery<
  Params,
  EffectParams,
  Result,
  Error = unknown,
  Src extends QuerySource | undefined = undefined,
  MappedError = Error,
>(
  config: MappedInput<
    MappedWithInitial<Params, EffectParams, Src, Result, Error, MappedError>,
    EffectParams,
    Result
  >,
): QueryOutput<Params, Result, Error, Result, MappedError, Result, EffectParams>;
export function createQuery<
  Params,
  EffectParams,
  Result,
  Error = unknown,
  Mapped = Result,
  Src extends QuerySource | undefined = undefined,
  MappedError = Error,
>(
  config: MappedInput<
    CreateQueryMappedConfig<Params, EffectParams, Src, Result, Error, Mapped, Result, MappedError>,
    EffectParams,
    Result
  >,
): QueryOutput<Params, Result, Error, Mapped, MappedError, Mapped | null, EffectParams>;
export function createQuery<Params, Result, Error = unknown, Mapped = Result, MappedError = Error>(
  config: CreateQueryConfigWithInitialMapped<Params, Result, Error, Mapped, MappedError> & Unmapped,
): QueryOutput<Params, Result, Error, Mapped, MappedError, Mapped>;
export function createQuery<Params, Result, Error = unknown, MappedError = Error>(
  config: CreateQueryConfigWithInitial<Params, Result, Error, MappedError> & Unmapped,
): QueryOutput<Params, Result, Error, Result, MappedError, Result>;
export function createQuery<Params, Result, Error = unknown, Mapped = Result, MappedError = Error>(
  config: CreateQueryHandlerConfigWithInitialMapped<Params, Result, Error, Mapped, MappedError> & Unmapped,
): QueryOutput<Params, Result, Error, Mapped, MappedError, Mapped>;
export function createQuery<Params, Result, Error = unknown, MappedError = Error>(
  config: CreateQueryHandlerConfigWithInitial<Params, Result, Error, MappedError> & Unmapped,
): QueryOutput<Params, Result, Error, Result, MappedError, Result>;
export function createQuery<Params, Result, Error = unknown, Mapped = Result, MappedError = Error>(
  config: CreateQueryConfig<Params, Result, Error, Mapped, Result, MappedError> & Unmapped,
): QueryOutput<Params, Result, Error, Mapped, MappedError>;
export function createQuery<Params, Result, Error = unknown, Mapped = Result, MappedError = Error>(
  config: CreateQueryHandlerConfig<Params, Result, Error, Mapped, Result, MappedError> & Unmapped,
): QueryOutput<Params, Result, Error, Mapped, MappedError>;
export function createQuery<Params, Result, Error = unknown, Mapped = Result, MappedError = Error>(
  config: QueryDefinition<Params, Result, Error, Mapped, MappedError>,
): QueryOutput<Params, Result, Error, Mapped, MappedError> {
  return buildQuery(config);
}

/** @internal Infinite queries transfer their public window, never private page attempts. */
export function buildQuery<Params, Result, Error, Mapped = Result, MappedError = Error>(
  config: QueryDefinition<Params, Result, Error, Mapped, MappedError>,
  worker: WorkerOptions<Params, Result> = {},
): QueryOutput<Params, Result, Error, Mapped, MappedError> {
  // the mapped-config extras (`source` / `mapParams`) are read loosely by the engine
  const query = createBaseQuery<Params, Result, Error, Mapped, MappedError>(
    config as CreateQueryConfig<Params, Result, Error, Mapped, Result, MappedError>,
    worker,
  );

  const {
    concurrency: strategy,
    retry: retries,
    cache: caching,
    timeout: deadline,
    debounce: delay,
  } = config;
  if (strategy != null) {
    concurrency(query, typeof strategy === 'string' || is.store(strategy) ? { strategy } : strategy);
  }
  if (retries != null) retry(query, retries);
  if (caching) cache(query, caching);
  if (deadline != null) timeout(query, deadline);
  if (delay != null) debounce(query, delay);
  if (config.fallback !== undefined) fallback(query, config.fallback);

  // validation: contract + custom validate
  const { contract, validate } = config;
  if (contract || validate) {
    const checks: Array<(result: unknown, params: Params) => string[] | null> = [];
    if (contract && !('parse' in contract)) {
      checks.push((result) => (contract.isData(result) ? null : contract.getErrorMessages(result)));
    }
    if (validate) {
      checks.push((result, params) => {
        const verdict = validate({ result: result as Result, params });
        if (verdict === true || verdict == null) return null;
        if (verdict === false) return ['Validation failed'];
        return verdict;
      });
    }
    configOf(query).validate = (result, params) => {
      for (const check of checks) {
        const messages = check(result, params);
        if (messages) return messages;
      }
      return null;
    };
  }

  if (config.tags?.length) wireTagInvalidation(query, config.tags);

  return query;
}
