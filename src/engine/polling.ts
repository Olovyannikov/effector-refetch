import {
  attach,
  createNode,
  createStore,
  is,
  step,
  type Scope,
  type Event,
  type EventCallable,
  type Store,
} from 'effector';
import { $queryServer } from '../defaults';
import type { QueryStatus } from '../types';
import { bindExternal } from './dispatch';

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
  stop: Event<unknown>,
  accepted: Event<unknown>,
  interval: number | Store<number>,
  { enabled, pending, status }: PollingContext,
  params: Store<Params>,
): void {
  const $ms = is.store(interval) ? interval : createStore(interval);
  const local = { serialize: 'ignore' } as const;
  const $timer = createStore<ReturnType<typeof setTimeout> | null>(null, local);
  // Cancellation keeps the last settled status. Settings updates alone
  // must not use that status to restart polling after teardown.
  const $stopped = createStore(false, local)
    .on(stop, () => true)
    .reset(accepted);
  const scheduleFx = attach({
    source: [$timer, $stopped, $queryServer, $ms, enabled, pending, status, params] as const,
    effect: ([timer, stopped, server, ms, enabled, pending, status, params], scope: Scope | undefined) => {
      if (timer !== null) clearTimeout(timer);
      if (stopped || server || !enabled || pending || status === 'initial') return null;
      // An overflowing delay can become a 1 ms timer and repeat after every response.
      if (!(ms > 0 && ms <= 2_147_483_647)) return null;
      return setTimeout(bindExternal(refresh, scope), ms, params);
    },
  });
  $timer.on(scheduleFx.doneData, (_, timer) => timer);
  // Capture the fork from the scheduling event. Batch simultaneous changes
  // at sample priority so they still produce a single timer.
  createNode({
    parent: [stop, accepted, settled, enabled.updates, $ms.updates, $queryServer.updates],
    node: [step.compute({ priority: 'sampler', batch: true, fn: (_, __, stack) => stack.scope })],
    child: [scheduleFx],
  });
}
