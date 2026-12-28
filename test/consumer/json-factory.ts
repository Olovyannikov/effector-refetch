import { createStore, type EffectResult } from 'effector';
import {
  createBarrier,
  createContract,
  isRequestError,
  createJsonMutation,
  createJsonQuery,
  createQueryFactory,
  type DataOf,
  type ErrorOf,
  type ParamsOf,
  type RawResultOf,
  type QueryFactory,
} from 'effector-refetch';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Check<T extends true> = T;

const factory: QueryFactory = createQueryFactory({ cache: true, retry: 1 });
type ReadOverloads = Check<Equal<typeof factory.createJsonQuery, typeof createJsonQuery>>;
type WriteOverloads = Check<Equal<typeof factory.createJsonMutation, typeof createJsonMutation>>;
const request = { url: '/users' };
const barrier = createBarrier();
const read = factory.createJsonQuery({
  request: { url: (id: number) => '/users/' + id },
  response: { format: 'text', contract: createContract({ parse: async (raw) => Number(raw) }) },
  mapData: ({ result, params }) => result.toFixed(params),
  initialData: '',
  mapError: ({ error, params }) => ({ id: params, code: isRequestError(error) ? error.status : undefined }),
  barrier,
  refetchInterval: createStore(0),
  structuralSharing: true,
  debug: true,
});
type Input = Check<Equal<ParamsOf<typeof read>, number>>;
type Raw = Check<Equal<RawResultOf<typeof read>, string | null>>;
type Display = Check<Equal<DataOf<typeof read>, string>>;
type Failure = Check<Equal<ErrorOf<typeof read>, { id: number; code: number | undefined }>>;
// @ts-expect-error a numeric id is required
read.start('1');
// @ts-expect-error raw cache entries precede parsing
read.cache.write({ params: 1, value: 1 });

const write = factory.createJsonMutation<{ name: string }, { id: number }>({
  request: { ...request, body: (user) => ({ name: user.name }) },
  barrier,
  debug: true,
});
type Saved = Check<Equal<EffectResult<typeof write.mutateAsync>, { id: number }>>;
// @ts-expect-error missing name
write.mutate({});
// @ts-expect-error factory mutations have no cache
factory.createJsonMutation({ request, cache: true });
// @ts-expect-error polling is a read policy
factory.createJsonMutation({ request, refetchInterval: 100 });
// @ts-expect-error explicit text response types must admit null for HTTP 204
factory.createJsonQuery<void, string>({ request, response: { format: 'text' } });
