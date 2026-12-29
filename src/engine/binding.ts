import type { Query, QueryStatus, UseQueryOptions } from '../types';
import { configOf } from './config';

// Keep the deadline private. Each framework binds the store to its own provider.
export function bindingUnits<P, R, E, M, D>(query: Query<P, R, E, M, D, any, any>) {
  const { state, isPlaceholderData, startAsync, ...units } = query['@@unitShape']();
  return { ...units, expiry: configOf(query).$expiry ?? query.$stale };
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
