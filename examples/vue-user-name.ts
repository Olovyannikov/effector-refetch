import { useStoreMap } from 'effector-vue/composition';
import { users, userName } from './users.js';

const $rows = users.$data.map((rows) => rows ?? []);

export function useUserName(id: () => number) {
  return useStoreMap({ store: $rows, keys: id, fn: userName });
}
