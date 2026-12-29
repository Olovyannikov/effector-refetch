import { allSettled, scopeBind, type EventCallable, type Scope } from 'effector';

// One wait restores the ambient fork after async effects. An event can arrive
// between Effector resolving that wait and the continuation running.
const dirty = new WeakMap<Scope, boolean>();

async function settle(scope: Scope) {
  do {
    dirty.set(scope, false);
    await allSettled(scope);
  } while (dirty.get(scope));
  dirty.delete(scope);
}

export function bindListener(unit: EventCallable<void>, scope?: Scope) {
  if (!scope) return () => unit();
  const fire = scopeBind(unit, { scope });
  return () => {
    fire();
    if (dirty.has(scope)) dirty.set(scope, true);
    else void settle(scope);
  };
}
