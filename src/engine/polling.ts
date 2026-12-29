import { attach, createStore, sample, scopeBind, type Event, type EventCallable, type Store } from 'effector';
import { $queryServer } from '../defaults';
import type { QueryStatus } from '../types';

interface PollingContext<Params> {
  ms: Store<number>;
  enabled: Store<boolean>;
  params: Store<Params | null>;
  status: Store<QueryStatus>;
  pending: Store<boolean>;
}

// Bind the callback to its fork, but keep the background timer outside
// Effector's in-flight effects. allSettled waits only for actual requests.
export function setupPolling<Params>(
  refresh: EventCallable<Params>,
  settled: Event<unknown>,
  stop: Event<unknown>[],
  stores: PollingContext<Params>,
): void {
  const $timer = createStore<ReturnType<typeof setTimeout> | null>(null, { serialize: 'ignore' });
  const scheduleFx = attach({
    source: { timer: $timer, server: $queryServer, ...stores },
    effect: ({ timer, server, ms, enabled, params, status, pending }, stopped: boolean) => {
      if (timer !== null) clearTimeout(timer);
      if (stopped || server || !enabled || pending || status === 'initial') return null;
      // An overflowing delay can become a 1 ms timer and repeat after every response.
      if (!(ms > 0 && ms <= 2_147_483_647)) return null;
      return setTimeout(scopeBind(refresh, { safe: true }), ms, (params ?? undefined) as Params);
    },
  });
  $timer.on(scheduleFx.doneData, (_, timer) => timer);
  sample({ clock: stop, fn: () => true, target: scheduleFx });
  sample({
    clock: [settled, stores.enabled.updates, stores.ms.updates, $queryServer.updates],
    fn: () => false,
    target: scheduleFx,
  });
}
