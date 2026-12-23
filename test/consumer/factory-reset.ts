import { allSettled, createEvent, fork, sample, type EventCallable } from 'effector';
import { createQueryFactory, type QueryFactory } from 'effector-refetch';

const factory: QueryFactory = createQueryFactory();
const reset: EventCallable<void> = factory.reset;
const logout = createEvent<void>();
sample({ clock: logout, target: reset });
allSettled(reset, { scope: fork() });
factory.reset();
// @ts-expect-error a factory reset has no predicate or payload
factory.reset({ predicate: () => true });
