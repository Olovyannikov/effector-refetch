import { createEffect, createStore, type EffectResult, type StoreValue } from 'effector';
import {
  createQuery,
  createQueryFactory,
  createJsonQuery,
  createJsonMutation,
  createMutation,
  createContract,
  standardSchemaContract,
  zodContract,
  type ParserContract,
} from 'effector-refetch';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Check<T extends true> = T;
const effect = createEffect((id: number) => String(id));
const contract = createContract({
  parse: async (raw, { signal }) => {
    signal.throwIfAborted();
    return Number(raw);
  },
});
const typed: ParserContract<number> = contract;
const query = createQuery({ effect, contract, validate: ({ result }) => result > 0 });
type Wire = Check<Equal<EffectResult<typeof query.effect>, string>>;
type Parsed = Check<Equal<StoreValue<typeof query.$data>, number | null>>;
type Returned = Check<Equal<EffectResult<typeof query.startAsync>, number>>;
query.cache.write({ params: 2, value: '2' });
// @ts-expect-error cache stores the input to the parser
query.cache.write({ params: 2, value: 2 });
const mapped = createQuery({
  effect,
  contract,
  source: createStore(2),
  mapParams: (p: string, n) => p.length + n,
  mapData: ({ result, params }) => result > params.length,
  initialData: false,
});
type Mapped = Check<Equal<StoreValue<typeof mapped.$data>, boolean>>;
const factory = createQueryFactory();
const standard = standardSchemaContract({
  '~standard': { validate: async (raw: unknown) => ({ value: Number(raw) }) },
});
const fromHandler = factory.createQuery({
  handler: (_p: string) => '123',
  contract: standard,
  initialData: 0,
});
type Handler = Check<Equal<StoreValue<typeof fromHandler.$data>, number>>;
const mutation = createMutation({ effect, contract, mapData: ({ result }) => ({ id: result.toFixed() }) });
type Write = Check<Equal<EffectResult<typeof mutation.mutateAsync>, { id: string }>>;
const request = { url: '/products' };
const json = createJsonQuery({
  request,
  response: { format: 'text', contract },
  mapData: ({ result }) => result.toFixed(),
  initialData: '',
});
type Text = Check<Equal<EffectResult<typeof json.effect>, string | null>>;
type Display = Check<Equal<StoreValue<typeof json.$data>, string>>;
const save = createJsonMutation({
  request,
  response: { contract: zodContract({ safeParse: () => ({ success: true as const, data: 42 as number }) }) },
});
type Saved = Check<Equal<EffectResult<typeof save.mutateAsync>, number>>;
// @ts-expect-error validation receives a number
createQuery({ effect, contract, validate: ({ result }) => result.toUpperCase() });
// @ts-expect-error a parsed numeric result cannot be seeded with raw text
createQuery({ effect, contract, initialData: '1' });
const plain = createQuery({ handler: async () => '7', contract });
plain.start();
const fromEffect = createMutation({ handler: async () => '7', contract });
fromEffect.mutate();
const answer = createJsonQuery({ request, response: { contract }, validate: ({ result }) => result > 0 });
type DefaultJson = Check<Equal<StoreValue<typeof answer.$data>, number | null>>;
