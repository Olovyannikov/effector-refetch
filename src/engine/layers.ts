import {
  combine,
  createEvent,
  createStore,
  sample,
  type Event,
  type EventCallable,
  type Store,
} from 'effector';
import { replaceEqualDeep, stableStringify } from '../utils';

type Apply<T> = (data: T | null) => T | null;
interface Layer<T> {
  owner: symbol;
  runId: number;
  key: unknown;
  apply: Apply<T>;
  settled?: boolean;
}

interface Finish<T> {
  owner: symbol;
  runId?: number;
  success: boolean;
  // A commit replaces the optimistic transform. Null drops it, undefined keeps it.
  apply?: Apply<T> | null;
}

// Only the wiring is shared by target. The edits themselves live in the fork.
export const targets = new WeakMap<object, ReturnType<typeof createLayers<any>>>();

export function createLayers<T>(
  $base: Store<T | null>,
  $record: Store<unknown>,
  setData: EventCallable<T | null>,
  reset: Event<void>,
  keyOf: (value: unknown) => string = stableStringify,
  purge?: EventCallable<void>,
) {
  const key = (record: unknown) => {
    try {
      return keyOf(record);
    } catch {
      return record;
    }
  };
  const $layers = createStore<Layer<T>[]>([], { serialize: 'ignore' }).reset(reset);
  const add = createEvent<Omit<Layer<T>, 'key'>>();
  const finish = createEvent<Finish<T>>();
  const added = sample({
    clock: add,
    source: $record,
    fn: (record, layer) => ({ ...layer, key: key(record) }),
  });
  $layers.on(added, (layers, layer) => [...layers, layer]);

  // A later success retains its place until all earlier edits on this key settle.
  // Only fold a settled prefix into the confirmed snapshot. An off-screen success
  // invalidates storage but must never update the visible record.
  const changed = sample({
    clock: finish,
    source: { layers: $layers, base: $base, record: $record },
    fn: ({ layers, base, record }, { owner, runId, apply, success }) => {
      const match = layers.find((l) => l.owner === owner && l.runId === runId);
      if (!match) return null;
      const visible = match.key === key(record);
      let blocked = false;
      const remaining: Layer<T>[] = [];
      for (let layer of layers) {
        if (layer === match) {
          if (apply === null) continue;
          layer = { ...layer, settled: true, apply: apply ?? layer.apply };
        }
        if (layer.key === match.key) {
          if (!layer.settled) blocked = true;
          if (!blocked) {
            if (visible) base = layer.apply(base);
            continue;
          }
        }
        remaining.push(layer);
      }
      return { layers: remaining, base, success, visible };
    },
  });
  const applied = sample({ clock: changed, filter: (v) => v !== null });
  $layers.on(applied, (_, next) => next.layers);
  // Publish the confirmed prefix in the same tick as its removal from the stack.
  sample({ clock: applied, filter: (v) => v.visible, fn: (v) => v.base, target: setData, batch: false });
  if (purge) sample({ clock: applied, filter: (v) => v.success, fn: () => undefined, target: purge });

  const $data = combine($base, $record, $layers, (base, record, layers) => {
    if (!layers.length) return base;
    const current = key(record);
    return layers.reduce((data, layer) => (layer.key === current ? layer.apply(data) : data), base);
  });
  const target = { $base, $data, add, finish };
  targets.set(setData, target);
  return target;
}

// Structural Patchable targets have no engine-owned base or record key.
// Ignore our own projection even if the target copies arrays or plain objects.
export function customLayers<T>($data: Store<T | null>, setData: EventCallable<T | null>) {
  const $base = createStore<T | null>($data.defaultState, { serialize: 'ignore' });
  const write = createEvent<T | null>();
  $base.on(write, (_, next) => next);
  const target = createLayers($base, createStore(null), write, createEvent());
  targets.set(setData, target);
  sample({
    clock: target.add,
    source: { view: target.$data, data: $data },
    filter: ({ view, data }) => replaceEqualDeep(view, data) !== view,
    fn: ({ data }) => data,
    target: write,
    batch: false,
  });
  sample({
    clock: $data.updates,
    source: target.$data,
    filter: (view, data) => replaceEqualDeep(view, data) !== view,
    fn: (_, data) => data,
    target: write,
  });
  sample({ clock: target.$data.updates, target: setData });
  return target;
}
