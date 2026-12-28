import { createEffect, createStore, type EffectError, type StoreValue, type EventPayload } from 'effector';
import {
  createQuery,
  createMutation,
  createQueryFactory,
  createJsonQuery,
  createJsonMutation,
  createInfiniteQuery,
  createContract,
  retry,
  fallback,
  type ErrorOf,
  type AbortError,
  type RequestError,
  type ValidationError,
  type TimeoutError,
} from 'effector-refetch';
import { useQuery } from 'effector-refetch/react';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Check<T extends true> = T;
type Raw = { status: number };
type Attempt = Raw | TimeoutError;
type Public = { id: number; message: string };
const effect = createEffect<number, string, Raw>(async (id) => String(id));
const query = createQuery({
  effect,
  mapError: ({ error, params }) => ({ id: params, message: String(error.status) }),
});
type RawEffect = Check<Equal<EffectError<typeof query.effect>, Raw>>;
type StoreFailure = Check<Equal<StoreValue<typeof query.$error>, Public | null>>;
type PublicFailure = Check<Equal<ErrorOf<typeof query>, Public>>;
type Finished = Check<Equal<EventPayload<typeof query.finished.fail>['error'], Public>>;
type Inspected = Check<Equal<EventPayload<typeof query.inspect.retry>['error'], Public>>;
type Settled = Check<Equal<Extract<EventPayload<typeof query.settled>, { status: 'fail' }>['error'], Public>>;
type State = Check<Equal<Extract<StoreValue<typeof query.$state>, { status: 'fail' }>['error'], Public>>;
type Async = Check<Equal<EffectError<typeof query.startAsync>, Public | AbortError>>;
type Shape = Check<Equal<StoreValue<ReturnType<(typeof query)['@@unitShape']>['error']>, Public | null>>;
const binding = useQuery(query);
type Binding = Check<Equal<typeof binding.error, Public | null>>;
retry(query, { times: 2, filter: ({ error }) => error.status === 503 });
fallback(query, ({ error }) => String(error.status));
// @ts-expect-error public errors omit the raw status
query.finished.fail.watch(({ error }) => error.status);
const mapped = createQuery({
  effect,
  source: createStore(2),
  mapParams: (id: string, n) => id.length + n,
  contract: createContract({ parse: (raw) => Number(raw) }),
  mapData: ({ result }) => result > 0,
  initialData: false,
  mapError: ({ error, params }) => ({ id: params, code: 'status' in error ? (error.status ?? 0) : 0 }),
});
type Mapped = Check<Equal<ErrorOf<typeof mapped>, { id: string; code: number }>>;
type Recovery = { params: string; result: boolean; originalError: Attempt | ValidationError };
type FinishedRecovery = Check<Equal<EventPayload<typeof mapped.finished.recovered>, Recovery>>;
type InspectedRecovery = Check<Equal<EventPayload<typeof mapped.inspect.recovered>, Recovery>>;
type SettledRecovery = Check<
  Equal<
    Extract<EventPayload<typeof mapped.settled>, { status: 'recovered' }>['originalError'],
    Attempt | ValidationError
  >
>;
type Data = Check<Equal<StoreValue<typeof mapped.$data>, boolean>>;
const mutation = createMutation({ effect, mapError: ({ error }) => error.status ?? 0 });
type Write = Check<Equal<EffectError<typeof mutation.mutateAsync>, number | AbortError>>;
type WriteEffect = Check<Equal<EffectError<typeof mutation.effect>, Raw>>;
const factory = createQueryFactory();
const byHandler = factory.createQuery({
  handler: (id: number) => String(id),
  mapError: ({ params }) => ({ id: params }),
  initialData: '',
});
type Handler = Check<Equal<ErrorOf<typeof byHandler>, { id: number }>>;
const save = factory.createMutation({ handler: (_: void) => 1, mapError: () => 'denied' as const });
type Save = Check<Equal<ErrorOf<typeof save>, 'denied'>>;
const request = { url: '/products' };
const json = createJsonQuery({
  request,
  response: { format: 'text' },
  mapError: ({ error }) => error.status ?? 0,
});
type Http = Check<Equal<ErrorOf<typeof json>, number>>;
type HttpEffect = Check<Equal<EffectError<typeof json.effect>, RequestError>>;
const upload = createJsonMutation({
  request,
  response: { contract: createContract({ parse: (raw) => Number(raw) }) },
  mapError: ({ error }) => error.message,
});
type Upload = Check<Equal<ErrorOf<typeof upload>, string>>;
const page = createInfiniteQuery({
  effect: createEffect<{ params: string; pageParam: number }, number, Raw>(async () => 1),
  initialPageParam: 0,
  getNextPageParam: () => 1,
  mapError: ({ error, params }) => ({ status: error.status ?? 0, q: params }),
});
type Page = Check<Equal<StoreValue<typeof page.$nextPageError>, { status: number; q: string } | null>>;
type PageEvent = Check<
  Equal<EventPayload<typeof page.finished.fail>['error'], { status: number; q: string }>
>;
const unchanged = createQuery({ effect });
type Default = Check<Equal<ErrorOf<typeof unchanged>, Attempt>>;
const explicit = createJsonQuery<void, number, number, Public>({
  request,
  mapError: () => ({ id: 1, message: 'oops' }),
});
type Explicit = Check<Equal<ErrorOf<typeof explicit>, Public>>;
const onlyThrows = createQuery({
  effect,
  mapError: () => {
    throw new Error('bad mapper');
  },
});
type Thrown = Check<Equal<ErrorOf<typeof onlyThrows>, Attempt>>;
const partial = createQuery({
  effect,
  mapError: ({ params }) => (params ? undefined : ('offline' as const)),
});
type PartialMapping = Check<Equal<ErrorOf<typeof partial>, Attempt | 'offline'>>;
