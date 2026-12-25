import { createEvent, createStore, type EffectResult } from 'effector';
import { createBarrier, createQueryFactory, type QueryFactoryDefaults } from 'effector-refetch';

const logout = createEvent();
const $strategy = createStore<'QUEUE' | 'TAKE_EVERY'>('QUEUE');
const defaults = {
  resetOn: logout,
  retry: 1,
  read: {
    concurrency: 'TAKE_LATEST',
    cache: { staleAfter: createStore(100) },
    enabled: createStore(true),
    refetchInterval: 1000,
    structuralSharing: true,
    retry: { times: createStore(2) },
  },
  write: { concurrency: $strategy, barrier: createBarrier(), debug: false },
} satisfies QueryFactoryDefaults;
const api = createQueryFactory(defaults);
const read = api.createQuery({ handler: (id: number) => id, initialData: 0 });
const save = api.createJsonMutation<string, number>({
  request: { url: '/save', body: (text) => ({ text }) },
  retry: 1,
});
const count: number = read.$data.getState();
const result: EffectResult<typeof save.mutateAsync> = count;
save.mutate('hello');
// @ts-expect-error read policies cannot change write params
save.mutate(result);
// @ts-expect-error write retries require per-mutation opt-in
createQueryFactory({ write: { retry: 1 } });
const shared = { concurrency: 'QUEUE', retry: 1 } as const;
// @ts-expect-error reusing a read policy cannot opt writes into retries
createQueryFactory({ write: shared });
// @ts-expect-error mutations cannot cache responses
createQueryFactory({ write: { cache: true } });
// @ts-expect-error enabled only applies to reads
createQueryFactory({ write: { enabled: createStore(false) } });
// @ts-expect-error mutation polling is forbidden
createQueryFactory({ write: { refetchInterval: 1000 } });
// @ts-expect-error resetOn belongs to the group
createQueryFactory({ read: { resetOn: logout } });
// @ts-expect-error invalid store values must not widen the strategy
createQueryFactory({ write: { concurrency: createStore('invalid') } });
