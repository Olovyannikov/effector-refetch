import { useStoreMap } from 'effector-react';
import { users, userName } from './users.js';

export function useUserName(id: number) {
  return useStoreMap({ store: users.$data, keys: [id], fn: (rows, [key]) => userName(rows, key) });
}
