import type { EffectError, EventPayload, StoreValue } from 'effector';
import {
  createContract,
  createJsonQuery,
  createJsonMutation,
  createQueryFactory,
  fallback,
  retry,
  isRequestError,
  isValidationError,
  isMappingError,
  type AbortError,
  type CreateJsonQueryConfig,
  type ErrorOf,
  type RequestError,
  type MappingError,
  type ValidationError,
} from 'effector-refetch';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Check<T extends true> = T;
type Checked = RequestError | ValidationError;
type Mapped = RequestError | MappingError;
type Both = Checked | MappingError;
const request = { url: '/count' };
const api = createQueryFactory();
const plain = createJsonQuery<void, number>({ request });
type Plain = Check<Equal<ErrorOf<typeof plain>, RequestError>>;
const plainWrite = api.createJsonMutation({ request, mapError: ({ error }) => error.kind });
type Kind = Check<Equal<ErrorOf<typeof plainWrite>, RequestError['kind']>>;

const checked = createJsonQuery<void, number>({
  request,
  validate: ({ result }) => result >= 0,
  retry: {
    times: 1,
    filter: ({ error }) => {
      // @ts-expect-error a validator can fail after a successful request
      error.kind;
      return isRequestError(error) && error.status === 503;
    },
  },
});
type Transport = Check<Equal<EffectError<typeof checked.effect>, RequestError>>;
type State = Check<Equal<StoreValue<typeof checked.$error>, Checked | null>>;
type FailedState = Check<
  Equal<Extract<StoreValue<typeof checked.$state>, { status: 'fail' }>['error'], Checked>
>;
type Start = Check<Equal<EffectError<typeof checked.startAsync>, Checked | AbortError>>;
type Failure = Check<Equal<EventPayload<typeof checked.finished.fail>['error'], Checked>>;
type Recovery = Check<Equal<EventPayload<typeof checked.finished.recovered>['originalError'], Checked>>;
// @ts-expect-error ValidationError has no request kind
checked.$error.getState()?.kind.toUpperCase();
retry(checked, {
  times: 1,
  filter: ({ error }) => {
    // @ts-expect-error validation errors lack an HTTP status
    error.status;
    return isValidationError(error);
  },
});
fallback(checked, ({ error }) => {
  // @ts-expect-error the cause can also be a validation failure
  error.kind;
  return isValidationError(error) ? 0 : -1;
});

const mapped = api.createJsonQuery({
  request,
  response: { format: 'text' },
  initialData: 0,
  mapData: ({ result }) => result?.length ?? 0,
});
type Mapping = Check<Equal<ErrorOf<typeof mapped>, Mapped>>;
type MappingRecovery = Check<
  Equal<EventPayload<typeof mapped.finished.recovered>['originalError'], RequestError>
>;
const parsed = createContract({ parse: (raw) => Number(raw) });
const both = api.createJsonMutation({
  request,
  response: { contract: parsed },
  mapData: ({ result }) => result.toFixed(),
});
type Combined = Check<Equal<ErrorOf<typeof both>, Both>>;
type Write = Check<Equal<EffectError<typeof both.mutateAsync>, Both | AbortError>>;
type Settled = Check<Equal<Extract<EventPayload<typeof both.settled>, { status: 'fail' }>['error'], Both>>;
type WriteRaw = Check<Equal<EffectError<typeof both.effect>, RequestError>>;
const formatted = createJsonMutation<number>({
  request,
  response: { format: 'blob' },
  validate: ({ result }) => result !== null,
});
type Formatted = Check<Equal<ErrorOf<typeof formatted>, Checked>>;
const legacy = createJsonQuery({
  request,
  response: { contract: createContract<string>({ isData: (value) => typeof value === 'string' }) },
});
type Legacy = Check<Equal<ErrorOf<typeof legacy>, Checked>>;
const custom = createJsonQuery<void, number, string, string>({
  request,
  validate: ({ result }) => result > 0,
  mapData: ({ result }) => result.toFixed(),
  mapError: ({ error }) => {
    // @ts-expect-error narrow the failure before accessing HTTP details
    error.status;
    if (isMappingError(error)) return error.stage;
    if (isValidationError(error)) return error.validationErrors.join(', ');
    return error.kind;
  },
});
type Public = Check<Equal<ErrorOf<typeof custom>, string>>;
type Original = Check<Equal<EventPayload<typeof custom.inspect.recovered>['originalError'], Checked>>;
const partial = createJsonMutation({
  request,
  response: { contract: parsed },
  mapError: ({ error }) => (isValidationError(error) ? ('invalid' as const) : undefined),
});
type PartialMapping = Check<Equal<ErrorOf<typeof partial>, 'invalid' | Checked>>;

const mixed = api.createJsonQuery({
  request,
  response: { contract: parsed },
  initialData: '',
  mapData: ({ result }) => result.toFixed(),
  mapError: ({ error }) => {
    type Input = Check<Equal<typeof error, Both>>;
    if (isMappingError(error)) return error.stage;
    if (isValidationError(error)) return 'invalid' as const;
    return error.kind;
  },
});
type Remapped = Check<Equal<ErrorOf<typeof mixed>, 'invalid' | MappingError['stage'] | RequestError['kind']>>;
const onlyMapper = createJsonMutation({
  request,
  mapData: ({ result }) => String(result),
  mapError: ({ error }) => {
    type Input = Check<Equal<typeof error, Mapped>>;
    return isMappingError(error) ? error.stage : error.kind;
  },
});
type Mapper = Check<Equal<ErrorOf<typeof onlyMapper>, MappingError['stage'] | RequestError['kind']>>;
const validator = createJsonQuery({
  request,
  validate: ({ result }) => !!result,
  mapError: ({ error }) => {
    type Input = Check<Equal<typeof error, Checked>>;
    return isValidationError(error) ? error.validationErrors : error.kind;
  },
});
type Validator = Check<Equal<ErrorOf<typeof validator>, string[] | RequestError['kind']>>;
const seeded = createJsonQuery<void, number>({
  request,
  validate: ({ result }) => result > 0,
  initialData: 0,
});
type Seeded = Check<Equal<ErrorOf<typeof seeded>, Checked>>;
const parsedOnly = createJsonQuery({ request, response: { contract: parsed } });
type Parser = Check<Equal<ErrorOf<typeof parsedOnly>, Checked>>;
const plainFormat = createJsonQuery({ request, response: { format: 'text' } });
type PlainFormat = Check<Equal<ErrorOf<typeof plainFormat>, RequestError>>;

// A widened configuration can contain either callback at runtime.
declare const config: CreateJsonQueryConfig<void, number>;
const configured = api.createJsonQuery(config);
type Configured = Check<Equal<ErrorOf<typeof configured>, Both>>;
