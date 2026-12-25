import {
  allSettled,
  createEffect,
  createEvent,
  createStore,
  fork,
  sample,
  type EventCallable,
} from 'effector';
import { createQueryFactory, type QueryFactory } from 'effector-refetch';

const factory: QueryFactory = createQueryFactory();
const reset: EventCallable<void> = factory.reset;
const logout = createEvent<void>();
sample({ clock: logout, target: reset });
allSettled(reset, { scope: fork() });
factory.reset();
// @ts-expect-error a factory reset has no predicate or payload
factory.reset({ predicate: () => true });

const switched = createEvent<{ id: number }>();
const $account = createStore<string | null>(null);
const leaveFx = createEffect(async (id: number) => id);
const triggers = [logout, switched, $account, leaveFx.done] as const;
createQueryFactory({ resetOn: triggers });
createQueryFactory({ resetOn: leaveFx });
createQueryFactory({ resetOn: [] });
const session = createQueryFactory({ resetOn: switched });
const resetSession: EventCallable<void> = session.reset;
// @ts-expect-error trigger payloads are not reset parameters
resetSession({ id: 1 });
// @ts-expect-error only Effector clocks can trigger a reset
createQueryFactory({ resetOn: () => undefined });
// @ts-expect-error each item must be an Effector clock
createQueryFactory({ resetOn: [logout, 'logout'] });
// @ts-expect-error resetOn belongs to the factory
session.createQuery({ handler: (id: number) => id, resetOn: logout });
