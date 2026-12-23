import {
  attach,
  combine,
  createEvent,
  createStore,
  sample,
  type Effect,
  type EventCallable,
  type Store,
} from 'effector';
import { $queryServer } from './defaults';
import { RequestError } from './request';

export interface Barrier {
  /** Whether the barrier is currently closed (queries wait). */
  $locked: Store<boolean>;
  /** Close the barrier — queries that try to run will wait. */
  lock: EventCallable<void>;
  /** Clear the manual lock. An active store can still keep queries waiting. */
  unlock: EventCallable<void>;
  __: {
    /**
     * Resolves immediately if open, otherwise when the barrier next opens *in the
     * scope that called it*. It's an effect, so a caller inside another effect's
     * handler stays on that scope (and can `scopeBind` it across an `await`).
     * An aborted signal ends only this wait. The query checks run currency on wake.
     */
    waitFx: Effect<void | AbortSignal, void>;
    /** Identifies reads interrupted by a lock, even if it has already reopened. */
    readonly $epoch?: Store<number>;
    readonly allowOfflineCache?: boolean;
    /** @deprecated call `waitFx` (kept so older callers keep compiling). */
    wait: () => Promise<void>;
  };
}

export interface CreateBarrierConfig {
  /**
   * A boolean sets the initial manual lock (default false). A store keeps the
   * barrier locked while true, independently of lock/unlock.
   */
  active?: boolean | Store<boolean>;
  /**
   * Run once per manual lock (e.g. a token refresh). Settling clears that lock
   * on success or failure. Changes to `active` do not trigger this effect.
   */
  perform?: Effect<void, any, any>;
}

/** Per-scope set of pending `waitFx` resolvers (`null` = not created for this scope yet). */
interface Waiters {
  list: Set<() => void>;
}

/**
 * A mutex/barrier for "pausing the environment". Queries gated by it wait while
 * it's locked, then resume in order. The classic use: on a 401, `lock()` to run
 * a token refresh, then `unlock()` lets the queued requests continue.
 *
 *   const authBarrier = createBarrier({ perform: refreshTokenFx });
 *   const { createQuery } = createQueryFactory({ barrier: authBarrier });
 *   sample({ clock: api.finished.fail, filter: ({ error }) => error.status === 401, target: authBarrier.lock });
 *
 * Fork-safe: both the lock flag and the queue of waiting runs live in stores, so
 * concurrent scopes (SSR requests, tests) block and release independently. Locking
 * it from outside effector's call stack — an HTTP layer that saw a 401, an SDK
 * callback — needs `scopeBind(barrier.lock)`, otherwise the call lands on the
 * scope-less app and the scoped queries never see it.
 */
export function createBarrier(config: CreateBarrierConfig = {}): Barrier {
  const { active = false } = config;
  const $manual = createStore(active === true, { serialize: 'ignore' });
  const lock = createEvent();
  const unlock = createEvent();

  $manual.on(lock, () => true).on(unlock, () => false);
  const $locked =
    typeof active === 'boolean' ? $manual : combine($manual, active, (manual, blocked) => manual || blocked);

  // Waiters are a mutable container held in a store, created lazily PER SCOPE: a
  // plain object literal in the initial value would be shared by every fork.
  const $waiters = createStore<Waiters | null>(null, { serialize: 'ignore' });
  const ensureWaiters = createEvent();
  $waiters.on(ensureWaiters, (current) => current ?? { list: new Set() });

  const waitFx = attach({
    source: { locked: $locked, waiters: $waiters, server: $queryServer },
    effect: ({ locked, waiters, server }, signal: AbortSignal | void) => {
      if (!locked || !waiters || signal?.aborted) return;
      return new Promise<void>((resolve, reject) => {
        const timer = server
          ? setTimeout(
              () => {
                cleanup();
                reject(new RequestError('Barrier wait timed out', { reason: 'timeout' }));
              },
              server === true ? 5000 : server.barrierTimeout,
            )
          : undefined;
        const cleanup = () => {
          clearTimeout(timer);
          waiters.list.delete(finish);
          signal?.removeEventListener('abort', finish);
        };
        const finish = () => {
          cleanup();
          resolve();
        };
        waiters.list.add(finish);
        signal?.addEventListener('abort', finish);
      });
    },
  });
  // create this scope's container before the effect reads it (pure priority first)
  sample({ clock: waitFx, target: ensureWaiters });

  // barrier opened -> release everyone waiting IN THIS SCOPE
  const releaseFx = attach({
    source: $waiters,
    effect: (waiters) => {
      if (!waiters) return;
      for (const finish of waiters.list) finish();
    },
  });
  sample({ clock: $locked.updates, filter: (locked) => !locked, target: releaseFx });

  if (config.perform) {
    // run `perform` when the manual lock engages (re-locks are no-ops,
    // since the store value doesn't change), then re-open when it settles.
    // $performing gates the unlock: a SHARED perform effect settling from an
    // unrelated call must not unlock a barrier that never started it. (Settles
    // are not attributable per-call, so an unrelated settle arriving WHILE the
    // barrier's own run is in flight still unlocks — use a dedicated effect per
    // barrier when that matters.)
    const $performing = createStore(0, { serialize: 'ignore' });
    const launched = sample({ clock: $manual.updates, filter: (locked) => locked });
    $performing.on(launched, (n) => n + 1);
    sample({ clock: launched, target: config.perform });
    const settledOurs = sample({
      clock: config.perform.finally,
      source: $performing,
      filter: (n) => n > 0,
    });
    $performing.on(settledOurs, (n) => Math.max(0, n - 1));
    sample({ clock: settledOurs, target: unlock });
  }

  const $epoch = createStore(0, { serialize: 'ignore' }).on(
    $locked.updates,
    (n, locked) => n + Number(locked),
  );
  return { $locked, lock, unlock, __: { waitFx, $epoch, wait: () => waitFx() } };
}
