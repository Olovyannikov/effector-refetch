import { createEvent, createStore } from 'effector';
import { storeOptions } from './snapshot';
import type { CacheAdapter, CacheEntry, Json } from '../types';

type LiveEntry = CacheEntry & { restored?: boolean };
type Snapshot = { key: string; value: Json; storedAt: number }[];

// Effector can return a restored store value directly on a second serialize(),
// before the first write. Keep that value JSON-safe as well.
class Entries extends Map<string, LiveEntry> {
  toJSON(): Snapshot {
    return Array.from(this, ([key, { value, storedAt }]) => ({ key, value: value as Json, storedAt }));
  }
}

function restoreEntries(snapshot: Snapshot | Entries) {
  const records = snapshot instanceof Entries ? snapshot.toJSON() : snapshot;
  const entries = new Entries();
  if (!Array.isArray(records)) return entries;
  for (const entry of records) {
    if (typeof entry?.key !== 'string' || !Number.isFinite(entry.storedAt) || !('value' in entry)) continue;
    const { key, value, storedAt } = entry;
    // Never take a trust marker from a client-supplied snapshot.
    entries.set(key, { value, storedAt, restored: true });
  }
  return entries;
}

// Each query owns a store. Never mutate its initial value or a snapshot
// held by an in-flight reader. Reads do not touch the store.
export function createEntryStore(name?: string) {
  const put = createEvent<CacheEntry & { key: string }>();
  const clear = createEvent();
  const $entries = createStore<Entries, Snapshot>(new Entries(), {
    ...storeOptions(name, name).ser('$cache'),
    serialize: name ? { write: (entries) => entries.toJSON(), read: restoreEntries } : 'ignore',
  })
    .on(put, (entries, { key, value, storedAt }) => new Entries(entries).set(key, { value, storedAt }))
    .reset(clear);
  return { $entries, put, clear };
}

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
