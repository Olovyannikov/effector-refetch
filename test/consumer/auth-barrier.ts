import { createEffect, createStore, type Store } from 'effector';
import { createBarrier, createQuery } from 'effector-refetch';

const $unauthorized = createStore(true);
const barrier = createBarrier({ active: $unauthorized });
const $locked: Store<boolean> = barrier.$locked;
const profile = createQuery({
  effect: createEffect((id: number) => ({ id })),
  barrier,
});

const result: Promise<{ id: number }> = profile.startAsync(1);
// @ts-expect-error a barrier must preserve the effect's parameter type
profile.startAsync('1');
// @ts-expect-error active requires a boolean or a boolean store
createBarrier({ active: createStore('guest') });
