import { is, sample, type Effect, type Event, type EventCallable, type Store } from 'effector';
import { customLayers, targets } from './engine/layers';
import type { Mutation, Query } from './types';

// Regular and infinite queries both write to their confirmed snapshot via setData.
export type Patchable<QM, Data extends QM | null = QM | null> = {
  $data: Store<Data>;
  __: { setData: EventCallable<QM | null> };
};

type DoneTrigger<P, R> = Query<P, any, any, R, any, any> | Mutation<P, any, any, R>;

export interface UpdateFromOperation<QM, P, R, Data extends QM | null = QM | null> {
  /** Query (or infinite query) whose data is patched. */
  query: Patchable<QM, Data>;
  /** A Mutation or Query — patch runs on its success. */
  on: DoneTrigger<P, R>;
  /** Compute the new query data from current data + the trigger's result/params. */
  fn: (ctx: { data: Data; result: R; params: P }) => NoInfer<QM & Data>;
}

export interface UpdateFromEvent<QM, T, Data extends QM | null = QM | null> {
  query: Patchable<QM, Data>;
  /** A raw Event or Effect — patch runs when it fires (effect: on success). */
  on: Event<T> | Effect<any, T, any>;
  fn: (ctx: { data: Data; payload: T }) => NoInfer<QM & Data>;
}

/**
 * Patch a query's data directly from a mutation result — no refetch. Works on
 * regular and infinite queries (for the latter, `data` is the page array).
 *
 *   update({ query: todosQuery, on: addTodo, fn: ({ data, result }) => [...(data ?? []), result] });
 */
export function update<QM, P, R, Data extends QM | null = QM | null>(
  config: UpdateFromOperation<QM, P, R, Data>,
): void;
export function update<QM, T, Data extends QM | null = QM | null>(config: UpdateFromEvent<QM, T, Data>): void;
export function update(config: any): void {
  const { query, on, fn } = config;
  const setData = query.__.setData as EventCallable<any>;
  const isOperation = on && typeof on === 'object' && 'finished' in on;
  // a throwing user fn skips the patch instead of killing the clock's propagation
  const SKIP = Symbol('skip');
  const guarded = (compute: () => any): any => {
    try {
      return compute();
    } catch {
      return SKIP;
    }
  };
  const wire = (clock: Event<any>, compute: (data: any, payload: any) => any) => {
    const proposed: Event<any> = sample({
      clock,
      source: targets.get(setData)?.$base ?? query.$data,
      fn: compute,
    });
    sample({ clock: proposed, filter: (v: any) => v !== SKIP, target: setData });
  };

  if (isOperation) {
    wire(on.finished.done as Event<any>, (data: any, p: any) =>
      guarded(() => fn({ data, result: p.result, params: p.params })),
    );
    return;
  }

  wire(is.effect(on) ? on.done : on, (data: any, payload: any) => guarded(() => fn({ data, payload })));
}

export interface OptimisticUpdateConfig<QM, P, R, Data extends QM | null = QM | null> {
  /** Query (or infinite query) whose data is patched optimistically. */
  query: Patchable<QM, Data>;
  /** Mutation that drives the optimistic update. */
  on: Mutation<P, any, any, R>;
  /** Show the edit on acceptance (default) or when the first effect attempt starts. */
  applyOn?: 'accept' | 'execute';
  /** Replay the visible edit over newer snapshots. */
  update: (ctx: { data: Data; params: P }) => NoInfer<QM & Data>;
  /** Skip this patch if the current data already contains the edit (e.g. by client ID). */
  isApplied?: (ctx: { data: Data; params: P }) => boolean;
  /** Reconcile this layer with the mapped result. Defaults to keeping the optimistic value. */
  commit?: (ctx: { data: Data; result: R; params: P }) => NoInfer<QM & Data>;
  /** Drop the layer on failure or cancellation. Default: true. */
  rollbackOnFailure?: boolean;
}

/** All operators on the target share its ordered, fork-local layers. */
export function optimisticUpdate<QM, P, R, Data extends QM | null = QM | null>(
  config: OptimisticUpdateConfig<QM, P, R, Data>,
): void {
  const { query, on, update, commit, isApplied, rollbackOnFailure = true } = config;
  const { setData } = query.__;
  const layers = targets.get(setData) ?? customLayers<QM>(query.$data, setData);
  const { accepted, succeeded, rejected, discarded } = on.__.runs;
  const owner = Symbol();
  const waiting = config.applyOn === 'execute';
  const patch = (params: P, done?: { result: R }) => (data: Data) => {
    try {
      if (isApplied?.({ data, params })) return data;
      data = update({ data, params });
      if (done && commit) data = commit({ data, params, result: done.result });
    } catch {
      // A throwing callback leaves the last valid value in place.
    }
    return data;
  };
  sample({
    clock: accepted,
    fn: ({ params, runId }) => ({ owner, runId, waiting, apply: patch(params) }),
    target: layers.add,
  });
  if (waiting)
    sample({
      clock: on.__.runFx,
      filter: ({ attempts }) => attempts === 0,
      fn: ({ runId }) => ({ owner, runId }),
      target: layers.activate,
    });
  sample({
    clock: succeeded,
    fn: ({ runId, result, params }) => ({
      owner,
      runId,
      success: true,
      apply: patch(params, { result }),
    }),
    target: layers.finish,
  });
  sample({
    clock: [rejected, discarded],
    fn: ({ runId }) => ({
      owner,
      runId,
      success: false,
      apply: rollbackOnFailure ? null : undefined,
    }),
    target: layers.finish,
  });
}
