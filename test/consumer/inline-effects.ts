import { createEffect, createStore, type EffectError, type EffectParams, type EffectResult } from 'effector';
import {
  createQuery,
  createMutation,
  createQueryFactory,
  createContract,
  type ErrorOf,
  type ParamsOf,
  type RawResultOf,
  type ResultOf,
  type DataOf,
  type AbortError,
} from 'effector-refetch';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Check<T extends true> = T;

const factory = createQueryFactory();
const effect = createEffect((id: number) => ({ id }));
const extractedRead = createQuery({ effect, mapData: ({ result }) => result.id });
const extractedWrite = createMutation({ effect, mapData: ({ result }) => result.id });

const query = createQuery({
  effect: createEffect((id: number) => ({ id })),
  mapData: ({ result }) => result.id,
});
const mutation = createMutation({
  effect: createEffect((id: number) => ({ id })),
  mapData: ({ result }) => result.id,
});
const read = factory.createQuery({
  effect: createEffect((id: number) => ({ id })),
  mapData: ({ result }) => result.id,
});
const write = factory.createMutation({
  effect: createEffect((id: number) => ({ id })),
  mapData: ({ result }) => result.id,
});
type SameQuery = Check<Equal<typeof query, typeof extractedRead>>;
type SameMutation = Check<Equal<typeof mutation, typeof extractedWrite>>;
type SameFactoryQuery = Check<Equal<typeof read, typeof extractedRead>>;
type SameFactoryMutation = Check<Equal<typeof write, typeof extractedWrite>>;
type ReadValue = Check<Equal<DataOf<typeof query>, number | null>>;
type WriteResult = Check<Equal<EffectResult<typeof write.mutateAsync>, number>>;

const mapped = factory.createQuery({
  effect: createEffect(async (id: number) => ({ id, name: 'Ada' })),
  source: createStore(2),
  mapParams: (key: string, offset) => Number(key) + offset,
  initialData: '',
  validate: ({ result, params }) => result.id > 0 && params.length > 0,
  mapData: ({ result, params }) => {
    type Input = Check<Equal<typeof params, string>>;
    type User = Check<Equal<typeof result, { id: number; name: string }>>;
    // @ts-expect-error mapData gets the user object
    result.missing;
    return result.name;
  },
  mapError: ({ error, params }) => {
    type Failure = Check<Equal<typeof error, Error>>;
    return { key: params, reason: error.message };
  },
});
type Public = Check<Equal<ParamsOf<typeof mapped>, string>>;
type Transport = Check<Equal<EffectParams<typeof mapped.effect>, number>>;
type Raw = Check<Equal<RawResultOf<typeof mapped>, { id: number; name: string }>>;
type Seeded = Check<Equal<DataOf<typeof mapped>, string>>;
type MappedFailure = Check<Equal<ErrorOf<typeof mapped>, { key: string; reason: string }>>;
// @ts-expect-error callers provide the public key
mapped.start(2);
// @ts-expect-error initialData keeps the store non-null
mapped.setData(null);

const save = createMutation({
  effect: createEffect(async (input: { id: number }) => String(input.id)),
  contract: createContract({ parse: (raw) => Number(raw) }),
  validate: ({ result }) => result > 0,
  mapData: ({ result, params }) => {
    type Parsed = Check<Equal<typeof result, number>>;
    type Input = Check<Equal<typeof params, { id: number }>>;
    // @ts-expect-error the parser already converted the raw string
    result.toUpperCase();
    return result === params.id;
  },
  mapError: ({ error, params }) => {
    // @ts-expect-error default effect failures have no status
    error.status;
    return { id: params.id, message: error.message };
  },
});
type RawWrite = Check<Equal<RawResultOf<typeof save>, string>>;
type ParsedWrite = Check<Equal<ResultOf<typeof save>, boolean>>;
type Failure = Check<
  Equal<EffectError<typeof save.mutateAsync>, { id: number; message: string } | AbortError>
>;
// @ts-expect-error mutations require the complete input
save.mutate({});
