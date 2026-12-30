import { createEvent, createNode, sample, scopeBind, step } from 'effector';
import type { Query } from '../types';
import { checkedConfig } from './config';

// Sibling components can render the same idle snapshot. Decide inside the fork
// when each mount fires, after earlier mounts have updated the pending state.
export function bindingUnits<P, R, E, M, D>(query: Query<P, R, E, M, D, any, any>) {
  const config = checkedConfig(query, scopeBind);
  const { state, isPlaceholderData, startAsync, ...units } = query['@@unitShape']();
  if (!config.mount) {
    config.mount = createEvent<true | 'always'>();
    const refresh = sample({
      clock: config.mount,
      source: [state, config.$expiry ?? units.stale, config.$replay] as const,
      filter: ([state, expiry], mode) =>
        state.enabled &&
        !state.pending &&
        state.status !== 'initial' &&
        (mode === 'always' || (typeof expiry === 'number' ? Date.now() >= expiry : expiry)),
      fn: ([, , params]) => params,
    });
    // Keep dispatch synchronous. Start the shared wait outside the provider
    // graph so allSettled captures the caller's context instead of this fork.
    createNode({
      parent: [refresh],
      node: [
        step.compute({
          fn: (params, _, { scope }) => {
            if (scope) queueMicrotask(() => config.trackScope(scope));
            return params;
          },
        }),
      ],
      child: [units.refetch],
    });
  }
  return { ...units, mount: config.mount };
}
