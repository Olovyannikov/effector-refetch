import type { EffectError, EffectParams, EffectResult, StoreValue } from 'effector';
import {
  createRequestFx,
  createQuery,
  createMutation,
  createQueryFactory,
  isRequestError,
  type AbortError,
  type AbortableEffect,
  type CreateRequestFxOptions,
  type ErrorOf,
  type RequestError,
} from 'effector-refetch';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Check<T extends true> = T;

const load = async (id: number) => String(id);
const defaultFx = createRequestFx(load);
const namedFx = createRequestFx(load, { name: 'load' });
const normalizedFx = createRequestFx<number, string>(load, { normalizeErrors: true });
type Default = Check<Equal<EffectError<typeof defaultFx>, RequestError>>;
type Named = Check<Equal<EffectError<typeof namedFx>, RequestError>>;
type Enabled = Check<Equal<EffectError<typeof normalizedFx>, RequestError>>;
const normalized = createQuery({ effect: normalizedFx });
type ReadFailure = Check<Equal<ErrorOf<typeof normalized>, RequestError>>;

declare const flag: boolean;
declare const options: CreateRequestFxOptions | undefined;
const dynamicFx = createRequestFx(load, { normalizeErrors: flag });
const configuredFx = createRequestFx<number, string>(load, options);
type Dynamic = Check<Equal<EffectError<typeof dynamicFx>, unknown>>;
type Configured = Check<Equal<EffectError<typeof configuredFx>, unknown>>;

const rawFx = createRequestFx<number, string>(load, { normalizeErrors: false });
type Raw = Check<Equal<typeof rawFx, AbortableEffect<number, string, unknown>>>;
// @ts-expect-error a raw failure can be any thrown value
rawFx.failData.watch((error) => error.kind);
const read = createQuery({
  effect: rawFx,
  retry: {
    times: 1,
    filter: ({ error }) => {
      type Attempt = Check<Equal<typeof error, unknown>>;
      return isRequestError(error) && error.status === 503;
    },
  },
  fallback: ({ error }) => {
    type Recovery = Check<Equal<typeof error, unknown>>;
    return isRequestError(error) ? error.kind : 'offline';
  },
});
type Public = Check<Equal<ErrorOf<typeof read>, unknown>>;
type State = Check<Equal<StoreValue<typeof read.$error>, unknown>>;
type Async = Check<Equal<EffectError<typeof read.startAsync>, unknown>>;
// @ts-expect-error narrow before accessing a normalized field
read.$error.getState()?.kind.toUpperCase();

const write = createMutation({
  effect: createRequestFx(
    async (id: number, { signal }) => {
      type Signal = Check<Equal<typeof signal, AbortSignal>>;
      return String(id);
    },
    { normalizeErrors: false },
  ),
  mapError: ({ error, params }) => {
    type Input = Check<Equal<typeof error, unknown>>;
    // @ts-expect-error even the existence of a status is unknown
    error.status;
    return { id: params, message: isRequestError(error) ? error.message : 'offline' };
  },
});
type Mapped = { id: number; message: string };
type Params = Check<Equal<EffectParams<typeof write.effect>, number>>;
type Result = Check<Equal<EffectResult<typeof write.mutateAsync>, string>>;
type Original = Check<Equal<EffectError<typeof write.effect>, unknown>>;
type Exposed = Check<Equal<ErrorOf<typeof write>, Mapped>>;
type MappedAsync = Check<Equal<EffectError<typeof write.mutateAsync>, Mapped | AbortError>>;
const api = createQueryFactory();
const byFactory = api.createMutation({ effect: dynamicFx });
type Factory = Check<Equal<ErrorOf<typeof byFactory>, unknown>>;
