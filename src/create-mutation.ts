import type { MappingError } from './mapping-error';
import type { ParserContract, ValidationError } from './validation';
import { is, type EventCallable } from 'effector';
import { buildQuery } from './create-query';
import type {
  CreateMutationConfig,
  CreateMutationHandlerConfig,
  Stages,
  ProcessingFailure,
  ProcessingError,
  MutationOutput,
} from './types';

interface ParsedMutations<Extra extends ProcessingFailure> {
  <P, R, T, E = unknown, M = T, MappedError = ProcessingError<E, Extra>>(
    config: Stages<Extra> &
      (
        | CreateMutationConfig<P, R, E, M, T, MappedError, Extra>
        | CreateMutationHandlerConfig<P, R, E, M, T, MappedError, Extra>
      ) & {
        contract: ParserContract<T>;
      },
  ): MutationOutput<P, R, E, M, MappedError, Extra>;
}

interface Mutations<Extra extends ProcessingFailure> {
  <Params, Result, Error = unknown, Mapped = Result, MappedError = ProcessingError<Error, Extra>>(
    config: Stages<Extra> & CreateMutationConfig<Params, Result, Error, Mapped, Result, MappedError, Extra>,
  ): MutationOutput<Params, Result, Error, Mapped, MappedError, Extra>;
  <Params, Result, Error = unknown, Mapped = Result, MappedError = ProcessingError<Error, Extra>>(
    config: Stages<Extra> &
      CreateMutationHandlerConfig<Params, Result, Error, Mapped, Result, MappedError, Extra>,
  ): MutationOutput<Params, Result, Error, Mapped, MappedError, Extra>;
}

interface MutationCreator
  extends
    ParsedMutations<ValidationError>,
    ParsedMutations<ProcessingFailure>,
    Mutations<never>,
    Mutations<ValidationError>,
    Mutations<MappingError>,
    Mutations<ProcessingFailure> {
  // Keep the same inference-only first overload as createQuery for inline effects.
  (
    config: (
      | CreateMutationConfig<unknown, unknown, unknown>
      | CreateMutationHandlerConfig<unknown, unknown, unknown>
    ) & { effect: never },
  ): unknown;
}

/**
 * A Mutation is a write-flavored Query: same effect-first engine (status,
 * retry, concurrency, lifecycle) but without cache / refresh / stale, and with
 * a `mutate` alias. Concurrency defaults to TAKE_EVERY so independent writes
 * don't cancel each other.
 */
export const createMutation: MutationCreator = buildMutation;

/** @internal */
export function buildMutation<Params, Result, Error = unknown, Mapped = Result, MappedError = Error>(
  config:
    | CreateMutationConfig<Params, Result, Error, Mapped, Result, MappedError, never>
    | CreateMutationHandlerConfig<Params, Result, Error, Mapped, Result, MappedError, never>,
): MutationOutput<Params, Result, Error, Mapped, MappedError> {
  // TAKE_EVERY by default so independent writes don't cancel each other — including
  // the object form when only a lane `key` is given.
  const cc = config.concurrency;
  const concurrencyOpt =
    cc == null
      ? ('TAKE_EVERY' as const)
      : typeof cc === 'object' && !is.store(cc) && cc.strategy == null
        ? { ...cc, strategy: 'TAKE_EVERY' as const }
        : cc;
  // Never replay a write because its scope enabled query retries.
  const retry = config.retry ?? 0;
  const query = buildQuery<Params, Result, Error, Mapped, MappedError>({
    ...config,
    retry,
    concurrency: concurrencyOpt,
  });

  const mutate = query.start;
  // eslint-disable-next-line effector/enforce-effect-naming-convention -- public API alias: `mutation.mutateAsync(params)`
  const mutateAsync = query.startAsync;

  return {
    start: query.start,
    startAsync: query.startAsync,
    mutate,
    mutateAsync,
    reset: query.reset,
    cancel: query.cancel,

    $data: query.$data,
    $error: query.$error,
    $status: query.$status,
    $pending: query.$pending,
    $inFlight: query.$inFlight,
    $fetching: query.$fetching,
    $succeeded: query.$succeeded,
    $failed: query.$failed,
    $finished: query.$finished,
    $params: query.$params,
    $dataParams: query.$dataParams,
    $errorParams: query.$errorParams,

    effect: query.effect,
    inspect: query.inspect,
    started: query.started,
    settled: query.settled,
    finished: query.finished,
    aborted: query.aborted,

    __: query.__,

    '@@unitShape': () => ({
      data: query.$data,
      error: query.$error,
      status: query.$status,
      pending: query.$pending,
      inFlight: query.$inFlight,
      fetching: query.$fetching,
      params: query.$params,
      dataParams: query.$dataParams,
      errorParams: query.$errorParams,
      start: query.start as EventCallable<Params>,
      startAsync: query.startAsync,
      mutate: mutate as EventCallable<Params>,
      mutateAsync,
      reset: query.reset,
      cancel: query.cancel,
    }),

    '@@trigger': query['@@trigger'],
  };
}
