import { createEvent, sample } from 'effector';
import {
  createQueryFactory,
  invalidate,
  invalidateTag,
  type InvalidationPolicy,
  type InvalidateTagPayload,
} from 'effector-refetch';

const on = createEvent<number>();
const factory = createQueryFactory();
const query = factory.createQuery({ handler: (key: string) => key });
const policy: InvalidationPolicy = { keys: 'current', revalidate: false };
invalidate({ on, refetch: query, ...policy });
factory.invalidate({ keys: 'all', predicate: (q) => q === query });
factory.invalidate();
invalidateTag('one');
invalidateTag(['one', 'two']);
const payload: InvalidateTagPayload = { tags: 'one', ...policy };
invalidateTag(payload);
sample({ clock: on, fn: () => ({ tags: ['one'], revalidate: false }), target: invalidateTag });
// @ts-expect-error a key policy must select all or current
invalidate({ on, refetch: query, keys: 'never' });
// @ts-expect-error a tag object needs tags
invalidateTag({ revalidate: false });
// @ts-expect-error revalidation is boolean
factory.invalidate({ revalidate: 'later' });
