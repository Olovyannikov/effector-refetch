import { allSettled, createEvent, scopeBind, type EventCallable, type Scope, type Store } from 'effector';
import { createBarrier, type Barrier } from './barrier';
import { checkedConfig } from './engine/config';
import { keepFresh } from './operators';
import type { Query } from './types';

type AnyQuery = Query<any, any, any, any>;

const noop = () => {};

function onWindow(event: string, handler: () => void): () => void {
  if (typeof window === 'undefined') return noop;
  window.addEventListener(event, handler);
  return () => window.removeEventListener(event, handler);
}

// DOM callbacks need to dispatch into the scope that registered them.
function trigger(unit: EventCallable<void>, scope?: Scope) {
  return scope ? () => void allSettled(unit, { scope }) : () => unit();
}

type RefreshEvent = 'focus' | 'online';

function refetchOnWindowEvent(query: AnyQuery, event: RefreshEvent, scope?: Scope): () => void {
  if (typeof window === 'undefined') return noop;
  // Both events replay the latest input through one permanent graph per query.
  const config = checkedConfig(query, scopeBind);
  if (!config.browser) {
    const fired = createEvent();
    keepFresh(query, { triggers: [fired] });
    config.browser = { fired, scopes: new WeakMap() };
  }
  const { fired, scopes } = config.browser;
  // Without a provider, the query itself identifies the root subscription.
  const owner = scope ?? query;
  let listeners = scopes.get(owner);
  if (!listeners) {
    listeners = { focus: 0, online: 0, fire: trigger(fired, scope) };
    scopes.set(owner, listeners);
  }
  if (listeners[event]++ === 0) window.addEventListener(event, listeners.fire);
  return () => {
    if (listeners && --listeners[event] === 0) window.removeEventListener(event, listeners.fire);
    // Each disposer owns one reference, even if cleanup runs twice.
    listeners = undefined;
  };
}

/**
 * Refetch the query when the window regains focus (browser only). The query must
 * have run at least once and be enabled. Returns an unsubscribe function. Pass a
 * `scope` to make the refetch fork-correct (fires into that scope via `allSettled`,
 * which holds the fork context across the async run chain).
 */
export function refetchOnWindowFocus(query: AnyQuery, scope?: Scope): () => void {
  return refetchOnWindowEvent(query, 'focus', scope);
}

/** Refetch the query when the network comes back online (browser only). Pass a `scope` for fork-correctness. */
export function refetchOnReconnect(query: AnyQuery, scope?: Scope): () => void {
  return refetchOnWindowEvent(query, 'online', scope);
}

export interface NetworkBarrier extends Barrier {
  /** `true` while the browser reports a connection. */
  $online: Store<boolean>;
  /** Stop listening to the `online`/`offline` events. */
  stop: () => void;
}

export interface CreateNetworkBarrierConfig {
  /** Allow cache reads while offline. Network requests still wait for reconnect. */
  allowOfflineCache?: boolean;
  /**
   * Lock/unlock inside this scope. The `online`/`offline` listeners fire outside
   * effector's call stack, so without it they target the scope-less app and queries
   * running in a fork never pause. Required in scoped apps (`@effector/next`, SSR-style
   * `fork()` setups).
   */
  scope?: Scope;
}

/**
 * A {@link Barrier} that locks while the browser is **offline** and unlocks on
 * reconnect. Gate queries with it (the `barrier` option, or a factory default)
 * so new runs wait for reconnect. Going offline does not interrupt an active request.
 *
 *   const offline = createNetworkBarrier();
 *   const q = createQuery({ effect: fetchFx, barrier: offline });
 *   // offline.$online drives a banner; offline.stop() on teardown
 *
 * Browser only (reads `navigator.onLine` + window events); on the server it
 * stays open (online). In a scoped app pass the scope — the DOM listeners fire
 * outside effector's call stack, so otherwise the lock lands on the scope-less
 * app and forked queries keep running: `createNetworkBarrier({ scope })`.
 */
export function createNetworkBarrier(config: CreateNetworkBarrierConfig = {}): NetworkBarrier {
  const barrier = createBarrier();
  const { scope } = config;
  const lock = trigger(barrier.lock, scope);
  // Node also exposes navigator, but has no browser online event to release a lock.
  if (typeof window !== 'undefined' && window.navigator?.onLine === false) lock();

  const offOffline = onWindow('offline', lock);
  const offOnline = onWindow('online', trigger(barrier.unlock, scope));

  return {
    ...barrier,
    __: { ...barrier.__, allowOfflineCache: config.allowOfflineCache },
    $online: barrier.$locked.map((locked) => !locked),
    stop: () => {
      offOffline();
      offOnline();
    },
  };
}
