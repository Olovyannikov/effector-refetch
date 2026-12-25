import { createEvent, createStore, createEffect, sample, type Event, type EventCallable } from 'effector';
import { AbortError } from '../abort';
import type { Caller } from '../types';

export type WithCaller = { caller: Caller | null };
export type Skipped = WithCaller & { skip: true };

// A reload spans several worker runs, and a new selection can disown a
// still-running page even under TAKE_EVERY. Own promises at window level.
export function createWindowCalls<Page, Failure>(name: (key: string) => string | undefined) {
  type Settlement = { caller: Caller; outcome: 'done' | 'fail'; value: unknown };
  const settled = createEvent<Settlement>();
  const $pending = createStore<Caller[]>([], { serialize: 'ignore' }).on(settled, (list, { caller }) =>
    list.filter((c) => c !== caller),
  );
  sample({
    clock: settled,
    target: createEffect(({ caller, outcome, value }: Settlement) => caller(outcome, value)),
  });

  function bind<P, Result = Page[] | null>(trigger: EventCallable<P>, key: string) {
    // Like startAsync, associate only the next synchronous event in this scope.
    const register = createEvent<Caller>();
    $pending.on(register, (list, caller) => [...list, caller]);
    const $next = createStore<Caller | null>(null, { serialize: 'ignore' }).on(register, (_, c) => c);
    const input = sample({ clock: trigger, source: $next, fn: (caller, params) => ({ caller, params }) });
    $next.reset(input);
    const triggerFx = createEffect<P, Result, Failure | AbortError>({
      name: name(key),
      handler: (params) =>
        new Promise<Result>((resolve, reject) => {
          register((kind, value) => (kind === 'done' ? resolve(value as Result) : reject(value)));
          trigger(params);
        }),
    });
    return { input, fx: triggerFx };
  }

  function admit<T extends WithCaller>(candidate: Event<T | Skipped>) {
    sample({
      clock: candidate.filterMap((v) => ('skip' in v ? (v.caller ?? undefined) : undefined)),
      fn: (caller) => ({ caller, outcome: 'done' as const, value: null }),
      target: settled,
    });
    return candidate.filterMap((v) => ('skip' in v ? undefined : v));
  }

  function reject(clock: Event<Caller>, reason: 'superseded' | 'take-first-busy') {
    sample({
      clock,
      fn: (caller) => ({ caller, outcome: 'fail' as const, value: new AbortError(reason) }),
      target: settled,
    });
  }

  const discard = createEvent<{ reason: 'cancelled' | 'superseded'; keep?: Caller | null }>();
  const abandoned = sample({
    clock: discard,
    source: $pending,
    filter: (list) => list.length > 0,
    fn: (list, { keep, reason }) => ({ callers: list.filter((c) => c !== keep), reason, keep }),
  });
  $pending.on(abandoned, (_, { keep }) => (keep ? [keep] : []));
  sample({
    clock: abandoned,
    target: createEffect(({ callers, reason }: { callers: Caller[]; reason: 'cancelled' | 'superseded' }) => {
      for (const caller of callers) caller('discarded', new AbortError(reason));
    }),
  });
  return { bind, admit, settled, reject, discard };
}
