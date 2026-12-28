import { createServerFn } from '@tanstack/react-start';
import { createQuery, createRequestFx } from 'effector-refetch';

const users = [
  { id: 1, name: 'Margaret' },
  { id: 2, name: 'Ada' },
];

const search = createServerFn({ method: 'GET' })
  .validator((q: unknown) => (typeof q === 'string' ? q : ''))
  .handler(({ data }) => users.filter((user) => user.name.toLowerCase().includes(data.toLowerCase())));

const find = createServerFn({ method: 'GET' })
  .validator((id: unknown) => {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new Error('Invalid ID');
    return id;
  })
  .handler(({ data }) => users.find((user) => user.id === data) ?? null);

export const list = createQuery({
  name: 'users-list',
  effect: createRequestFx((q: string, { signal }) => search({ data: q, signal })),
});

export const detail = createQuery({
  name: 'users-detail',
  effect: createRequestFx((id: number, { signal }) => find({ data: id, signal })),
});
