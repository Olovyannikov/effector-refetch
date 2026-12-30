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

export function trackScope(scope: Scope) {
  if (dirty.has(scope)) dirty.set(scope, true);
  else void settle(scope);
}

export function bindListener(unit: EventCallable<void>, scope?: Scope) {
  const fire = scope ? bindExternal(unit, scope) : unit;
  return () => fire();
}

export function bindExternal<P>(unit: EventCallable<P>, scope: Scope | undefined) {
  const fire = scopeBind(unit, { scope, safe: true });
  if (!scope) return fire;
  return (params: P) => {
    fire(params);
    trackScope(scope);
  };
}
