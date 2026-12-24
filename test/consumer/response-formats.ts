import { type EffectResult, type StoreValue } from 'effector';
import {
  createJsonQuery,
  createJsonMutation,
  createJsonRequestFx,
  createContract,
  type CreateJsonQueryConfig,
  type ResponseFormat,
} from 'effector-refetch';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Check<T extends true> = T;
const request = { url: '/export' };
const text = createJsonQuery({ request, response: { format: 'text' } });
type Text = Check<Equal<EffectResult<typeof text.startAsync>, string | null>>;
type TextStore = Check<Equal<StoreValue<typeof text.$data>, string | null>>;
const mapped = createJsonQuery({
  request,
  response: { format: 'arrayBuffer' },
  validate: ({ result }) => result === null || result.byteLength > 0,
  mapData: ({ result }) => result?.byteLength ?? 0,
  initialData: 0,
});
type Raw = Check<Equal<EffectResult<typeof mapped.effect>, ArrayBuffer | null>>;
type Mapped = Check<Equal<StoreValue<typeof mapped.$data>, number>>;
const upload = createJsonMutation({ request, response: { format: 'blob' } });
type Upload = Check<Equal<EffectResult<typeof upload.mutateAsync>, Blob | null>>;
const download = createJsonRequestFx(request, { format: 'arrayBuffer' });
type Download = Check<Equal<EffectResult<typeof download>, ArrayBuffer | null>>;
const user = createJsonQuery({
  request,
  response: { format: 'json', contract: createContract<{ id: number }>({ isData: () => true }) },
});
type User = Check<Equal<EffectResult<typeof user.startAsync>, { id: number }>>;
const config: CreateJsonQueryConfig<number, string | null> = { request, response: { format: 'text' } };
const configured = createJsonQuery(config);
type Configured = Check<Equal<EffectResult<typeof configured.startAsync>, string | null>>;
type Formats = Check<Equal<ResponseFormat, 'json' | 'text' | 'blob' | 'arrayBuffer'>>;
// @ts-expect-error unsupported format
createJsonRequestFx(request, { format: 'xml' });
// @ts-expect-error incompatible explicit result
createJsonQuery<void, number>({ request, response: { format: 'text' } });
const numbers = createContract<number>({ isData: () => true });
// @ts-expect-error a binary decoder cannot return a number
createJsonMutation({ request, response: { format: 'blob', contract: numbers } });
// @ts-expect-error initial data must match the decoded body
createJsonQuery({ request, response: { format: 'blob' }, initialData: 'no' });
const length = createJsonQuery({
  request,
  response: { format: 'text' },
  mapData: ({ result }) => result?.length ?? 0,
});
type Length = Check<Equal<EffectResult<typeof length.startAsync>, number>>;
const seeded = createJsonQuery({ request, response: { format: 'text' }, initialData: 'loading' });
type Seeded = Check<Equal<StoreValue<typeof seeded.$data>, string | null>>;
const typed = createJsonQuery<number>({ request: { url: (id) => '/' + id }, response: { format: 'text' } });
type Typed = Check<Equal<EffectResult<typeof typed.startAsync>, string | null>>;
const typedFx = createJsonRequestFx<number>({ url: (id) => '/' + id }, { format: 'blob' });
type TypedFx = Check<Equal<EffectResult<typeof typedFx>, Blob | null>>;
const typedMutation = createJsonMutation<number>({
  request: { url: (id) => '/' + id },
  response: { format: 'arrayBuffer' },
});
type TypedMutation = Check<Equal<EffectResult<typeof typedMutation.mutateAsync>, ArrayBuffer | null>>;
