import { createEffect } from 'effector';
import { cache, createQuery, type CacheConfig } from 'effector-refetch';

const effect = createEffect((id: number) => ({ id }));
const options: CacheConfig<number> = { serialize: true, key: (id) => id.toFixed() };
const q = createQuery({ name: 'items', effect, cache: options, mapParams: (id: string) => +id });
const read: Promise<{ id: number }> = q.startAsync('7');
cache(q, { serialize: false, key: (id) => id.toFixed() });
// @ts-expect-error serialization is an explicit boolean option
cache(q, { serialize: 'yes' });
