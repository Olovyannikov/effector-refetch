import { useQuery } from 'effector-refetch/solid';
import { createMemo, type Accessor } from 'solid-js';
import { users, userName } from './users.js';

export function useUserName(id: Accessor<number>) {
  const { data } = useQuery(users);
  return createMemo(() => userName(data(), id()));
}
