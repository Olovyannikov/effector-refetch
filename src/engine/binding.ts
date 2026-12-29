import { createEvent, sample, scopeBind } from 'effector';
import type { Query } from '../types';
import { configOf } from './config';

// Each Effector runtime tracks its own active fork. Binding a foreign unit can
// read a scoped snapshot while silently dispatching its triggers at the root.
export function bindingConfig(query: Query<any, any, any, any, any, any, any>) {
  const config = configOf(query);
  if (config?.scopeBind !== scopeBind) throw new Error('Use one Effector runtime');
  return config;
}

// Sibling components can render the same idle snapshot. Decide inside the fork
// when each mount fires, after earlier mounts have updated the pending state.
export function bindingUnits<P, R, E, M, D>(query: Query<P, R, E, M, D, any, any>) {
  const config = bindingConfig(query);
  const { state, isPlaceholderData, startAsync, ...units } = query['@@unitShape']();
  if (!config.mount) {
    config.mount = createEvent<true | 'always'>();
    sample({
      clock: config.mount,
      source: [state, config.$expiry ?? units.stale] as const,
      filter: ([state, expiry], mode) =>
        state.enabled &&
        !state.pending &&
        state.status !== 'initial' &&
        (mode === 'always' || (typeof expiry === 'number' ? Date.now() >= expiry : expiry)),
      fn: ([state]) => (state.params ?? undefined) as P,
      target: units.refetch,
    });
  }
  return { ...units, mount: config.mount };
}
