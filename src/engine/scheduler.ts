import { sameVersion, type CacheVersion } from './cache';
import type { ConcurrencyStrategy } from '../types';

export interface Slot {
  runId: number;
  lane: string | symbol;
  key: string | null;
  cacheVersion?: CacheVersion;
  queued: boolean;
  skipLookup: boolean;
}

// The list is local to a fork. Keep the reservation until the terminal outcome,
// including cache lookup, debounce, barrier waits and every retry attempt.
export function admit<T extends Slot>(active: readonly T[], run: T, strategy: ConcurrencyStrategy) {
  const lane = active.filter((item) => item.lane === run.lane);
  // A refresh may share an effect, but cannot take a pending cache hit.
  const owner =
    run.key == null || strategy === 'QUEUE'
      ? undefined
      : lane.find(
          (item) =>
            item.key === run.key &&
            sameVersion(item.cacheVersion, run.cacheVersion, run.key) &&
            (!run.skipLookup || item.skipLookup),
        );
  if (owner) return { kind: 'join' as const, owner, run };
  if (lane.length && strategy === 'TAKE_FIRST') return { kind: 'busy' as const, run };
  const replaced = strategy === 'TAKE_LATEST' ? lane : [];
  const retained = replaced.length ? active.filter((item) => item.lane !== run.lane) : active;
  const slot = strategy === 'QUEUE' && lane.length ? { ...run, queued: true } : run;
  return { kind: 'accept' as const, run: slot, replaced, active: [...retained, slot] };
}

// Resolve a reserved slot without moving it behind newer starts. Deferred
// peers will compare their keys in turn, in the barrier's FIFO wake order.
export function resume<T extends Slot & { deferred?: ConcurrencyStrategy }>(
  active: readonly T[],
  run: T,
  strategy?: ConcurrencyStrategy,
) {
  let replaced: readonly T[] = [];
  if (strategy) {
    const other = active.filter((item) => item.runId !== run.runId);
    const decision = admit(
      other.filter((item) => !item.deferred),
      run,
      strategy,
    );
    if (decision.kind !== 'accept') return { ...decision, active: other };
    replaced = decision.replaced;
  }
  const retained = replaced.length ? active.filter((item) => !replaced.includes(item)) : active;
  // A later wake-up in this lane may still supersede this candidate.
  // Let all waiters from the same unlock compare keys before dispatch.
  const competing =
    strategy === 'TAKE_LATEST' &&
    retained.some((item) => item.lane === run.lane && item.runId > run.runId && item.deferred);
  return {
    kind: competing ? ('recheck' as const) : ('ready' as const),
    run,
    replaced,
    active: retained.map((item) => (item.runId === run.runId ? run : item)),
  };
}

export function complete<T extends Slot>(active: readonly T[], runId: number) {
  const finished = active.find((run) => run.runId === runId);
  if (!finished) return { active };
  const remaining = active.filter((run) => run !== finished);
  const index = remaining.findIndex((run) => run.lane === finished.lane);
  if (index < 0 || remaining.some((run) => run.lane === finished.lane && !run.queued))
    return { active: remaining, finished };
  const next = { ...remaining[index], queued: false };
  remaining[index] = next;
  return { active: remaining, finished, next };
}
