import { createEvent, sample, scopeBind } from 'effector';
import type { Query } from '../types';
import { checkedConfig } from './config';

// Sibling components can render the same idle snapshot. Decide inside the fork
// when each mount fires, after earlier mounts have updated the pending state.
export function bindingUnits<P, R, E, M, D>(query: Query<P, R, E, M, D, any, any>) {
  const config = checkedConfig(query, scopeBind);
  const { state, isPlaceholderData, startAsync, ...units } = query['@@unitShape']();
  if (!config.mount) {
    config.mount = createEvent<true | 'always'>();
    sample({
      clock: config.mount,
      source: [state, config.$expiry ?? units.stale, config.$replay] as const,
      filter: ([state, expiry], mode) =>
        state.enabled &&
        !state.pending &&
        state.status !== 'initial' &&
        (mode === 'always' || (typeof expiry === 'number' ? Date.now() >= expiry : expiry)),
      fn: ([, , params]) => params,
      target: units.refetch,
    });
  }
  return { ...units, mount: config.mount };
}
