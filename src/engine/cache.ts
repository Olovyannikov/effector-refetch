import type { CacheAdapter } from '../types';

// Distinguish shared namespaces from query names. Encoding the complete tuple
// keeps "users" from matching "users:recent" even with arbitrary custom keys.
let nextId = 0;
const session = Math.random().toString(36);
export function cachePrefix(name?: string, namespace?: string): string {
  const identity =
    namespace != null ? ['shared', namespace] : name != null ? ['query', name] : [session, ++nextId];
  return 'er1:' + JSON.stringify(identity) + ':';
}

// Legacy adapters without enumeration can only remove keys observed in this
// process. Keep that index off the adapter itself, which may be frozen.
const observed = new WeakMap<CacheAdapter, Set<string>>();
export function rememberKey(adapter: CacheAdapter, key: string) {
  if (adapter.purgePrefix || adapter.dump) return;
  let keys = observed.get(adapter);
  if (!keys) {
    keys = new Set();
    observed.set(adapter, keys);
  }
  keys.add(key);
}

export async function purgeNamespace(adapter: CacheAdapter, prefix: string) {
  if (adapter.purgePrefix) return adapter.purgePrefix(prefix);
  const keys = observed.get(adapter);
  const entries = adapter.dump?.().map(({ key }) => key) ?? Array.from(keys ?? []);
  await Promise.all(
    entries
      .filter((key) => key.startsWith(prefix))
      .map((key) => {
        keys?.delete(key);
        return adapter.remove(key);
      }),
  );
}
