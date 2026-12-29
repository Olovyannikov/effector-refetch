import {
  attach,
  createStore,
  is,
  sample,
  scopeBind,
  type Event,
  type EventCallable,
  type Store,
} from 'effector';
import { $queryServer } from '../defaults';
import type { QueryStatus } from '../types';

interface PollingContext {
  enabled: Store<boolean>;
  pending: Store<boolean>;
  status: Store<QueryStatus>;
}

// Bind the callback to its fork, but keep the background timer outside
// Effector's in-flight effects. allSettled waits only for actual requests.
export function setupPolling<Params>(
  refresh: EventCallable<Params>,
  settled: Event<unknown>,
  stop: Event<unknown>[],
  interval: number | Store<number>,
  { enabled, pending, status }: PollingContext,
  params: Store<Params>,
): void {
  const $ms = is.store(interval) ? interval : createStore(interval);
  const $timer = createStore<ReturnType<typeof setTimeout> | null>(null, { serialize: 'ignore' });
  const scheduleFx = attach({
    source: { timer: $timer, server: $queryServer, ms: $ms, enabled, pending, status, params },
    effect: ({ timer, server, ms, enabled, pending, status, params }, stopped: boolean) => {
      if (timer !== null) clearTimeout(timer);
      if (stopped || server || !enabled || pending || status === 'initial') return null;
      // An overflowing delay can become a 1 ms timer and repeat after every response.
      if (!(ms > 0 && ms <= 2_147_483_647)) return null;
      return setTimeout(scopeBind(refresh, { safe: true }), ms, params);
    },
  });
  $timer.on(scheduleFx.doneData, (_, timer) => timer);
  sample({ clock: stop, fn: () => true, target: scheduleFx });
  sample({
    clock: [settled, enabled.updates, $ms.updates, $queryServer.updates],
    fn: () => false,
    target: scheduleFx,
  });
}
