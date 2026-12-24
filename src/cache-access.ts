import type { Query } from './types';

/**
 * Read a query's current data imperatively (no-scope store — for a single client
 * app; in scoped code read `scope.getState(query.$data)` instead).
 */
export function getQueryData<Params, Result, Error, Mapped, Data = Mapped | null>(
  query: Query<Params, Result, Error, Mapped, Data, any, any>,
): Data {
  return query.$data.getState();
}

/**
 * Write a query's `$data` imperatively — a value, or an updater `(prev) => next`.
 * Evicts the displayed record's cached raw response without triggering a request.
 *
 *   setQueryData(todosQuery, (todos) => [...(todos ?? []), newTodo]);
 *
 * For a specific fork, target the public events with allSettled or scopeBind.
 * The updater receives the confirmed data in that scope, before optimistic layers.
 *
 *   await allSettled(todosQuery.updateData, { scope, params: updater });
 */
export function setQueryData<Params, Result, Error, Mapped, Data extends Mapped | null = Mapped | null>(
  query: Query<Params, Result, Error, Mapped, Data, any, any>,
  updater: NoInfer<Data> | ((prev: Data) => NoInfer<Data>),
): void {
  if (typeof updater === 'function') {
    query.updateData(updater as (prev: Data) => Data);
  } else {
    query.setData(updater);
  }
}
