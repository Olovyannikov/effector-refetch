import { createEffect, createStore, type EffectParams, type EffectResult } from 'effector';
import {
  createQuery,
  createQueryFactory,
  createContract,
  cache,
  concurrency,
  type DataOf,
  type ErrorOf,
  type ParamsOf,
  type ResultOf,
  type RawResultOf,
  type CreateQueryMappedConfig,
  type CreateQueryMappedHandlerConfig,
} from 'effector-refetch';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Check<T extends true> = T;
const factory = createQueryFactory();
const $offset = createStore(2);
const handler = (id: number) => ({ id });
const effect = createEffect<number, { id: number }, unknown>(handler);
const opts = { source: $offset, mapParams: (key: string, offset: number) => Number(key) + offset };
const direct = createQuery({ handler, ...opts });
const member = factory.createQuery({ handler, ...opts });
const fromEffect = createQuery({ effect, ...opts });
type SameDirect = Check<Equal<typeof direct, typeof fromEffect>>;
type SameMember = Check<Equal<typeof member, typeof fromEffect>>;
type Input = Check<Equal<ParamsOf<typeof direct>, string>>;
type Transport = Check<Equal<EffectParams<typeof member.effect>, number>>;
type Display = Check<Equal<DataOf<typeof direct>, { id: number } | null>>;
const typedEffect: CreateQueryMappedConfig<string, number, typeof $offset, { id: number }, unknown> = {
  effect,
  ...opts,
};
const typedHandler: CreateQueryMappedHandlerConfig<string, number, typeof $offset, { id: number }, unknown> =
  { handler, ...opts };
createQuery(typedEffect).effect(1);
createQuery(typedHandler).start('1');
cache(member, { key: (id) => id.toFixed() });
concurrency(member, { key: (key) => key.toLowerCase() });
// @ts-expect-error the public input precedes mapParams
member.start(1);
// @ts-expect-error the effect sees the mapped input
direct.effect('1');

const seeded = factory.createQuery({
  source: { offset: $offset, owner: createStore('Ada') },
  mapParams: (key: string, { offset, owner }) => ({ id: Number(key) + offset, owner }),
  handler: async ({ id, owner }) => ({ name: owner.toUpperCase(), id }),
  cache: { key: ({ id, owner }) => owner + id.toFixed() },
  validate: ({ result, params }) => result.id > 0 && params.length > 0,
  mapData: ({ result, params }) => {
    type Record = Check<Equal<typeof result, { name: string; id: number }>>;
    type Key = Check<Equal<typeof params, string>>;
    // @ts-expect-error result is not any
    result.missing;
    return result.name;
  },
  mapError: ({ error, params }) => ({ message: String(error), key: params }),
  initialData: '',
});
type Seed = Check<Equal<DataOf<typeof seeded>, string>>;
type Failure = Check<Equal<ErrorOf<typeof seeded>, { message: string; key: string }>>;
type Request = Check<Equal<EffectParams<typeof seeded.effect>, { id: number; owner: string }>>;
// @ts-expect-error initialData keeps the store non-null
seeded.setData(null);

const parsed = createQuery({
  handler: async (id: number) => String(id),
  mapParams: (key: string) => +key,
  contract: createContract({ parse: (raw) => Number(raw) }),
  mapData: ({ result, params }) => result.toFixed(params.length),
  initialData: '',
});
type Parsed = Check<Equal<EffectResult<typeof parsed.startAsync>, string>>;
type Raw = Check<Equal<RawResultOf<typeof parsed>, string>>;
type ParsedSeed = Check<Equal<DataOf<typeof parsed>, string>>;
const simple = createQuery({ mapParams: (id: number) => String(id), handler: (key) => key.length });
type Simple = Check<Equal<ResultOf<typeof simple>, number>>;
const nullable = createQuery({
  handler: (n: number): number | null => n || null,
  mapParams: (key: string) => +key,
  initialData: null,
});
type Nullable = Check<Equal<DataOf<typeof nullable>, number | null>>;
// @ts-expect-error mapParams must return the handler input
createQuery({ handler, mapParams: (key: string) => key });
// @ts-expect-error a numeric result cannot be seeded with a string
createQuery({ handler: (id: number) => id, mapParams: (key: string) => +key, initialData: 'bad' });
// @ts-expect-error source supplies a number
factory.createQuery({ handler, source: $offset, mapParams: (key: string, n: string) => Number(key + n) });
// @ts-expect-error choose one transport
createQuery({ ...opts, handler, effect });

const invalid = { handler, mapParams: (key: string) => key };
// @ts-expect-error a stored config must also match the handler input
createQuery(invalid);
const both = { ...opts, handler, effect };
// @ts-expect-error a stored config must also choose a single transport
factory.createQuery(both);
const parsedOnly = factory.createQuery({
  ...opts,
  handler,
  contract: createContract({ parse: (raw) => String(raw) }),
});
type ParsedOnly = Check<Equal<DataOf<typeof parsedOnly>, string | null>>;
const parsedWithSeed = createQuery({
  ...opts,
  handler,
  contract: createContract({ parse: (raw) => String(raw) }),
  initialData: '',
});
type ParsedWithSeed = Check<Equal<DataOf<typeof parsedWithSeed>, string>>;
createQuery({
  ...opts,
  handler,
  cache: {
    key: (id) => {
      // @ts-expect-error cache receives the mapped number
      return id.toUpperCase();
    },
  },
});
