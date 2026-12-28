import { createEvent, sample } from 'effector';
import { createQuery } from 'effector-refetch';

const users = [
  { id: 1, name: 'Margaret' },
  { id: 2, name: 'Ada' },
];
export const listOpened = createEvent<string>();
export const detailOpened = createEvent<number>();

export const list = createQuery({
  name: 'users-list',
  handler: (q: string) => users.filter((user) => user.name.toLowerCase().includes(q.toLowerCase())),
});
export const detail = createQuery({
  name: 'users-detail',
  handler: (id: number) => users.find((user) => user.id === id) ?? null,
});

sample({ clock: listOpened, target: list.start });
sample({ clock: detailOpened, target: detail.start });
