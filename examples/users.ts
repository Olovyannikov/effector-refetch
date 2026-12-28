import { createJsonQuery } from 'effector-refetch';

type User = { id: number; name: string };

export const users = createJsonQuery<void, User[]>({
  name: 'users',
  request: { url: '/api/users' },
});

export function userName(rows: User[] | null, id: number) {
  return rows?.find((user) => user.id === id)?.name ?? null;
}
