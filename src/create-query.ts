import type { MappingError } from './mapping-error';
import type { ParserContract, ValidationError } from './validation';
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
  Stages,
  ProcessingFailure,
  ProcessingError,
  QueryOutput,
  QuerySource,
  WithMappedHandler,
} from './types';

// A stored config bypasses excess property checks. Keep incompatible mappings
// from falling through to an overload that would expose the handler input on start.
type Unmapped = { mapParams?: never };
type MappedInput<Config, EP, R> = (Config & { handler?: never }) | WithMappedHandler<Config, EP, R>;

type QueryDefinition<P, R, E, M, MappedError> =
  | CreateQueryConfig<P, R, E, M, R, MappedError, never>
  | CreateQueryHandlerConfig<P, R, E, M, R, MappedError, never>
  | MappedInput<
      CreateQueryMappedConfig<P, unknown, QuerySource | undefined, R, E, M, R, MappedError, never>,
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
  Extra extends ProcessingFailure,
> extends CreateQueryMappedConfig<P, EP, S, R, E, M, R, MappedError, Extra> {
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
  Extra extends ProcessingFailure,
> extends CreateQueryMappedConfig<P, EP, S, R, E, R, R, MappedError, Extra> {
  initialData: R;
  mapData?: undefined;
}

type ParsedQuery<P, R, E, T, M, MappedError, Extra extends ProcessingFailure> = (
  | CreateQueryConfig<P, R, E, M, T, MappedError, Extra>
  | CreateQueryHandlerConfig<P, R, E, M, T, MappedError, Extra>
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
  Extra extends ProcessingFailure,
> extends CreateQueryMappedConfig<P, EP, S, R, E, M, T, MappedError, Extra> {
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
  Extra extends ProcessingFailure,
> extends ParsedMapped<P, EP, S, R, E, T, M, MappedError, Extra> {
  initialData: M;
  mapData: (ctx: { result: T; params: P }) => M;
}

// Match mapParams first so mapData sees the public params even when source
// needs contextual typing. With initialData the store keeps Mapped exactly.
// Dedicated interfaces (not `& { initialData }` intersections) keep the
// context-sensitive `mapData` inference intact, and the mapData/no-mapData split
// gives `Mapped` the right inference candidates: a bare `initialData: null` types
// against `Result` instead of collapsing the store type to `null`.
interface ParsedWithMapping {
  <
    P,
    EP,
    R,
    T,
    E = unknown,
    M = T,
    S extends QuerySource | undefined = undefined,
    MappedError = ProcessingError<E, ProcessingFailure>,
  >(
    config: MappedInput<ParsedMappedInitial<P, EP, S, R, E, T, M, MappedError, ProcessingFailure>, EP, R>,
  ): QueryOutput<P, R, E, M, MappedError, M, EP, ProcessingFailure>;
  <
    P,
    EP,
    R,
    T,
    E = unknown,
    M = T,
    S extends QuerySource | undefined = undefined,
    MappedError = ProcessingError<E, ProcessingFailure>,
  >(
    config: MappedInput<
      ParsedMapped<P, EP, S, R, E, T, M, MappedError, ProcessingFailure> & { initialData: NoInfer<M> },
      EP,
      R
    >,
  ): QueryOutput<P, R, E, M, MappedError, M, EP, ProcessingFailure>;
  <
    P,
    EP,
    R,
    T,
    E = unknown,
    M = T,
    S extends QuerySource | undefined = undefined,
    MappedError = ProcessingError<E, ProcessingFailure>,
  >(
    config: MappedInput<ParsedMapped<P, EP, S, R, E, T, M, MappedError, ProcessingFailure>, EP, R>,
  ): QueryOutput<P, R, E, M, MappedError, M | null, EP, ProcessingFailure>;

  <P, R, T, E = unknown, M = T, MappedError = ProcessingError<E, ProcessingFailure>>(
    config: ParsedQuery<P, R, E, T, M, MappedError, ProcessingFailure> & {
      initialData: M;
      mapData: (ctx: { result: T; params: P }) => M;
    },
  ): QueryOutput<P, R, E, M, MappedError, M, P, ProcessingFailure>;
}

interface ParsedQueries<Extra extends ProcessingFailure> {
  <P, R, T, E = unknown, M = T, MappedError = ProcessingError<E, Extra>>(
    config: Stages<Extra> & ParsedQuery<P, R, E, T, M, MappedError, Extra> & { initialData: NoInfer<M> },
  ): QueryOutput<P, R, E, M, MappedError, M, P, Extra>;
  <P, R, T, E = unknown, M = T, MappedError = ProcessingError<E, Extra>>(
    config: Stages<Extra> & ParsedQuery<P, R, E, T, M, MappedError, Extra>,
  ): QueryOutput<P, R, E, M, MappedError, M | null, P, Extra>;
}

interface MappedQueries<Extra extends ProcessingFailure> {
  <
    Params,
    EffectParams,
    Result,
    Error = unknown,
    Mapped = Result,
    Src extends QuerySource | undefined = undefined,
    MappedError = ProcessingError<Error, Extra>,
  >(
    config: Stages<Extra> &
      MappedInput<
        MappedWithInitialAndMapData<Params, EffectParams, Src, Result, Error, Mapped, MappedError, Extra>,
        EffectParams,
        Result
      >,
  ): QueryOutput<Params, Result, Error, Mapped, MappedError, Mapped, EffectParams, Extra>;
  <
    Params,
    EffectParams,
    Result,
    Error = unknown,
    Src extends QuerySource | undefined = undefined,
    MappedError = ProcessingError<Error, Extra>,
  >(
    config: Stages<Extra> &
      MappedInput<
        MappedWithInitial<Params, EffectParams, Src, Result, Error, MappedError, Extra>,
        EffectParams,
        Result
      >,
  ): QueryOutput<Params, Result, Error, Result, MappedError, Result, EffectParams, Extra>;
  <
    Params,
    EffectParams,
    Result,
    Error = unknown,
    Mapped = Result,
    Src extends QuerySource | undefined = undefined,
    MappedError = ProcessingError<Error, Extra>,
  >(
    config: Stages<Extra> &
      MappedInput<
        CreateQueryMappedConfig<Params, EffectParams, Src, Result, Error, Mapped, Result, MappedError, Extra>,
        EffectParams,
        Result
      >,
  ): QueryOutput<Params, Result, Error, Mapped, MappedError, Mapped | null, EffectParams, Extra>;
}

interface Queries<Extra extends ProcessingFailure> {
  <Params, Result, Error = unknown, Mapped = Result, MappedError = ProcessingError<Error, Extra>>(
    config: Stages<Extra> &
      CreateQueryConfigWithInitialMapped<Params, Result, Error, Mapped, MappedError, Extra> &
      Unmapped,
  ): QueryOutput<Params, Result, Error, Mapped, MappedError, Mapped, Params, Extra>;
  <Params, Result, Error = unknown, MappedError = ProcessingError<Error, Extra>>(
    config: Stages<Extra> &
      CreateQueryConfigWithInitial<Params, Result, Error, MappedError, Extra> &
      Unmapped,
  ): QueryOutput<Params, Result, Error, Result, MappedError, Result, Params, Extra>;
  <Params, Result, Error = unknown, Mapped = Result, MappedError = ProcessingError<Error, Extra>>(
    config: Stages<Extra> &
      CreateQueryHandlerConfigWithInitialMapped<Params, Result, Error, Mapped, MappedError, Extra> &
      Unmapped,
  ): QueryOutput<Params, Result, Error, Mapped, MappedError, Mapped, Params, Extra>;
  <Params, Result, Error = unknown, MappedError = ProcessingError<Error, Extra>>(
    config: Stages<Extra> &
      CreateQueryHandlerConfigWithInitial<Params, Result, Error, MappedError, Extra> &
      Unmapped,
  ): QueryOutput<Params, Result, Error, Result, MappedError, Result, Params, Extra>;
  <Params, Result, Error = unknown, Mapped = Result, MappedError = ProcessingError<Error, Extra>>(
    config: Stages<Extra> &
      CreateQueryConfig<Params, Result, Error, Mapped, Result, MappedError, Extra> &
      Unmapped,
  ): QueryOutput<Params, Result, Error, Mapped, MappedError, Mapped | null, Params, Extra>;
  <Params, Result, Error = unknown, Mapped = Result, MappedError = ProcessingError<Error, Extra>>(
    config: Stages<Extra> &
      CreateQueryHandlerConfig<Params, Result, Error, Mapped, Result, MappedError, Extra> &
      Unmapped,
  ): QueryOutput<Params, Result, Error, Mapped, MappedError, Mapped | null, Params, Extra>;
}

// Try the narrowest applicable set of failures first within each family.
interface QueryCreator
  extends
    ParsedWithMapping,
    ParsedQueries<ValidationError>,
    ParsedQueries<ProcessingFailure>,
    MappedQueries<MappingError>,
    MappedQueries<ProcessingFailure>,
    Queries<never>,
    Queries<ValidationError>,
    Queries<MappingError>,
    Queries<ProcessingFailure> {
  // Like createInfiniteQuery, resolve inline createEffect calls before contextual
  // typing of callbacks. This first candidate cannot match a real effect, but
  // keeps the config keys available for editor completion.
  (config: QueryDefinition<unknown, unknown, unknown, unknown, unknown> & { effect: never }): unknown;
}

/**
 * Inline options use the same operators as standalone configuration.
 * Stores are read in the active scope.
 *
 * With `mapParams` (+ optional `source` stores, read fork-correctly), public
 * params are mapped into the effect's params before every run — the
 * `attach({ source, mapParams })` idiom that also works for abortable
 * (`createRequestFx`) effects. The cache key is computed from the mapped params.
 */
export const createQuery: QueryCreator = function createQuery<
  Params,
  Result,
  Error = unknown,
  Mapped = Result,
  MappedError = Error,
>(
  config: QueryDefinition<Params, Result, Error, Mapped, MappedError>,
): QueryOutput<Params, Result, Error, Mapped, MappedError> {
  return buildQuery(config);
};

/** @internal Infinite queries transfer their public window, never private page attempts. */
export function buildQuery<Params, Result, Error, Mapped = Result, MappedError = Error>(
  config: QueryDefinition<Params, Result, Error, Mapped, MappedError>,
  worker: WorkerOptions<Params, Result> = {},
): QueryOutput<Params, Result, Error, Mapped, MappedError> {
  // the mapped-config extras (`source` / `mapParams`) are read loosely by the engine
  const query = createBaseQuery<Params, Result, Error, Mapped, MappedError>(
    config as CreateQueryConfig<Params, Result, Error, Mapped, Result, MappedError, never>,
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
