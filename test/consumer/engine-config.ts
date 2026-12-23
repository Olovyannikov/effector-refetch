import { createMutation, createQuery } from 'effector-refetch';

const handler = (id: number) => id;
const query = createQuery({ handler });
const mutation = createMutation({ handler });

type EngineSetter =
  | 'setStrategy'
  | 'setLaneKey'
  | 'setRetry'
  | 'setCache'
  | 'setValidate'
  | 'setTimeout'
  | 'setDebounce'
  | 'setFallback'
  | 'setBarrier';
type Keys<T extends { __: object }> = keyof T | keyof T['__'];
type AssertNever<T extends never> = T;
export type PrivateSetters = AssertNever<Extract<EngineSetter, Keys<typeof query> | Keys<typeof mutation>>>;
