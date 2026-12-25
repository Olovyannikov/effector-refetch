import { createEvent, createStore } from 'effector';
import { storeOptions } from './snapshot';
import type { CacheAdapter, CacheEntry, Json } from '../types';

// Invalidation fences older reads and writes while keeping optimistic edits
// attached to their namespace. A session purge rotates both identities.
export interface CacheVersion {
  namespace: symbol;
  generation: symbol;
  edits?: ReadonlyMap<string, symbol>;
}
const initialVersion = (namespace = Symbol()): CacheVersion => ({ namespace, generation: Symbol() });
function edited(version: CacheVersion, key: string): CacheVersion {
  return { ...version, edits: new Map(version.edits).set(key, Symbol()) };
}
export function sameVersion(a?: CacheVersion, b?: CacheVersion, key?: string | null) {
  return (
    a === b || (a?.generation === b?.generation && (key == null || a?.edits?.get(key) === b?.edits?.get(key)))
  );
}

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
  const put = createEvent<CacheEntry & { key: string; replace?: boolean }>();
  const clear = createEvent<boolean>();
  const remove = createEvent<string>();
  const $entries = createStore<Entries, Snapshot>(new Entries(), {
    ...(name && storeOptions(name, name).ser('$cache')),
    serialize: name ? { write: (entries) => entries.toJSON(), read: restoreEntries } : 'ignore',
  })
    .on(put, (entries, { key, value, storedAt }) => new Entries(entries).set(key, { value, storedAt }))
    .on(remove, (entries, key) => {
      if (!entries.has(key)) return entries;
      const next = new Entries(entries);
      next.delete(key);
      return next;
    })
    .reset(clear);
  const $version = createStore(initialVersion(), { serialize: 'ignore' })
    .on(clear, (version, retain) => initialVersion(retain ? version.namespace : undefined))
    .on(remove, edited)
    .on(put, (version, { key, replace }) => (replace ? edited(version, key) : version));
  return { $entries, put, clear, remove, $version };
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

// The storage instance and exact prefix determine which queries share writes.
// Keep unrelated namespaces independent, including on frozen adapters.
interface Namespace {
  version: CacheVersion;
  pending?: Promise<void>;
  blocked?: boolean;
  failedKeys?: Set<string>;
}
const namespaces = new WeakMap<CacheAdapter, Map<string, Namespace>>();

export function namespaceOf(adapter: CacheAdapter, prefix: string) {
  let index = namespaces.get(adapter);
  if (!index) namespaces.set(adapter, (index = new Map()));
  let state = index.get(prefix);
  if (!state) index.set(prefix, (state = { version: initialVersion() }));
  return state;
}

// Reserve the slot before calling the adapter. Its own callbacks can trigger
// another purge synchronously. A failure must still release the next slot.
async function enqueue(state: Namespace, task: () => void | Promise<void>) {
  const previous = state.pending;
  let release!: () => void;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  state.pending = done;
  try {
    if (previous) await previous;
    const result = task();
    if (result) await result;
  } finally {
    if (state.pending === done) state.pending = undefined;
    release();
  }
}

export function writeEntry(
  adapter: CacheAdapter,
  prefix: string,
  key: string,
  entry: CacheEntry,
  replace = false,
) {
  const state = namespaceOf(adapter, prefix);
  if (replace) state.version = edited(state.version, key);
  return enqueue(state, async () => {
    rememberKey(adapter, key);
    await adapter.set(key, entry.value, entry.storedAt);
    state.failedKeys?.delete(key);
  });
}

export function removeEntry(adapter: CacheAdapter, prefix: string, key: string) {
  const state = namespaceOf(adapter, prefix);
  state.version = edited(state.version, key);
  return enqueue(state, async () => {
    try {
      await adapter.remove(key);
      observed.get(adapter)?.delete(key);
      state.failedKeys?.delete(key);
    } catch (error) {
      // A stale record may still be readable. Ignore only this key until
      // storage confirms its replacement, removal or a full purge.
      (state.failedKeys ??= new Set()).add(key);
      throw error;
    }
  });
}

export function purgeNamespace(adapter: CacheAdapter, prefix: string, preserveNamespace: boolean) {
  const state = namespaceOf(adapter, prefix);
  state.version = initialVersion(preserveNamespace ? state.version.namespace : undefined);
  return enqueue(state, async () => {
    // A failed cleanup may leave old records behind. Bypass reads until a
    // successful purge, and retain failed keys for adapters without dump().
    state.blocked = true;
    await removeEntries(adapter, prefix);
    state.failedKeys = undefined;
    state.blocked = false;
  });
}

async function removeEntries(adapter: CacheAdapter, prefix: string) {
  if (adapter.purgePrefix) return adapter.purgePrefix(prefix);
  const keys = observed.get(adapter);
  const entries = adapter.dump?.().map(({ key }) => key) ?? Array.from(keys ?? []);
  const results = await Promise.allSettled(
    entries
      .filter((key) => key.startsWith(prefix))
      .map(async (key) => {
        await adapter.remove(key);
        keys?.delete(key);
      }),
  );
  for (const result of results) if (result.status === 'rejected') throw result.reason;
}
