import { scopeBind } from 'effector';
import type { Query, QueryStatus, UseQueryOptions } from '../types';
import { configOf } from './config';

// Each Effector runtime tracks its own active fork. Binding a foreign unit can
// read a scoped snapshot while silently dispatching its triggers at the root.
export function bindingConfig(query: Query<any, any, any, any, any, any, any>) {
  const config = configOf(query);
  if (config?.scopeBind !== scopeBind) throw new Error('Use one Effector runtime');
  return config;
}

// Keep the deadline private. Each framework binds the store to its own provider.
export function bindingUnits<P, R, E, M, D>(query: Query<P, R, E, M, D, any, any>) {
  const { state, isPlaceholderData, startAsync, ...units } = query['@@unitShape']();
  return { ...units, expiry: bindingConfig(query).$expiry ?? query.$stale };
}

export function shouldRefetchOnMount(
  mode: UseQueryOptions['refetchOnMount'],
  status: QueryStatus,
  enabled: boolean,
  expiry: boolean | number,
) {
  if (!mode || status === 'initial' || !enabled) return false;
  return mode === 'always' || expiry === true || (typeof expiry === 'number' && Date.now() >= expiry);
}
