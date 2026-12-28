import { createEffect, type EffectError, type EventPayload, type StoreValue } from 'effector';
import {
  createContract,
  createQuery,
  createMutation,
  createQueryFactory,
  retry,
  fallback,
  isMappingError,
  isValidationError,
  type AbortError,
  type CreateQueryConfig,
  type ErrorOf,
  type ValidationError,
  type MappingError,
  type TimeoutError,
  isTimeoutError,
} from 'effector-refetch';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Check<T extends true> = T;
type Domain = { code: string };
type AttemptFailure = Domain | TimeoutError;
type Checked = AttemptFailure | ValidationError;
type Mapped = AttemptFailure | MappingError;
type Both = Checked | MappingError;
const effect = createEffect<number, string, Domain>(async (id) => String(id));
const api = createQueryFactory();
const plain = api.createMutation({ effect });
type Plain = Check<Equal<ErrorOf<typeof plain>, AttemptFailure>>;

const read = createQuery<number, string, Domain>({
  effect,
  validate: ({ result }) => !!result,
  retry: {
    times: 1,
    filter: ({ error }) => {
      // @ts-expect-error a successful effect can still fail validation
      return error.code === 'temporary';
    },
  },
  fallback: ({ error }) => (isValidationError(error) || isTimeoutError(error) ? '' : error.code),
});
type Raw = Check<Equal<EffectError<typeof read.effect>, Domain>>;
type StoreFailure = Check<Equal<StoreValue<typeof read.$error>, Checked | null>>;
type Failed = Check<Equal<EventPayload<typeof read.finished.fail>['error'], Checked>>;
type Recovery = Check<Equal<EventPayload<typeof read.finished.recovered>['originalError'], Checked>>;
type Async = Check<Equal<EffectError<typeof read.startAsync>, Checked | AbortError>>;
// @ts-expect-error a validation failure has no domain code
read.$error.getState()?.code;

const write = createMutation({ effect, mapData: ({ result }) => result.length });
type Write = Check<Equal<EffectError<typeof write.mutateAsync>, Mapped | AbortError>>;
// @ts-expect-error a mapper can fail
write.inspect.fail.watch(({ error }) => (isTimeoutError(error) ? '' : error.code));
const keyed = api.createQuery({ effect, mapParams: (key: string) => +key });
type Keyed = Check<Equal<ErrorOf<typeof keyed>, Mapped>>;
retry(keyed, { times: 1, filter: ({ error }) => !isTimeoutError(error) && error.code === 'temporary' });
fallback(keyed, ({ error }) => (isTimeoutError(error) ? '' : error.code));

const contract = createContract({ parse: (raw) => Number(raw) });
const parsed = api.createMutation({
  effect,
  contract,
  mapData: ({ result }) => result > 0,
  retry: {
    times: 1,
    filter: ({ error }) => {
      type Attempt = Check<Equal<typeof error, Checked>>;
      return !isValidationError(error);
    },
  },
  mapError: ({ error }) => {
    type Input = Check<Equal<typeof error, Both>>;
    // @ts-expect-error neither processing error guarantees a domain code
    error.code;
    return isMappingError(error)
      ? error.stage
      : isValidationError(error)
        ? 'invalid'
        : isTimeoutError(error)
          ? 'expired'
          : error.code;
  },
});
type Public = Check<Equal<ErrorOf<typeof parsed>, string>>;
type MutationRaw = Check<Equal<EffectError<typeof parsed.effect>, Domain>>;
const seeded = createQuery({ effect, contract, initialData: 0 });
type Seeded = Check<Equal<ErrorOf<typeof seeded>, Checked>>;
type Data = Check<Equal<StoreValue<typeof seeded.$data>, number>>;
const partial = api.createQuery({
  effect,
  mapData: ({ result }) => +result,
  mapError: ({ error }) => (isMappingError(error) ? ('broken' as const) : undefined),
});
type PartialFailure = Check<Equal<ErrorOf<typeof partial>, Mapped | 'broken'>>;
const untyped = createMutation({ handler: (id: number) => id, validate: () => false });
type Untyped = Check<Equal<ErrorOf<typeof untyped>, unknown>>;
declare const config: CreateQueryConfig<number, string, Domain>;
const configured = createQuery(config);
type Configured = Check<Equal<ErrorOf<typeof configured>, Both>>;
