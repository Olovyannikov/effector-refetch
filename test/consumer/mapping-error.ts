import { createEffect } from 'effector';
import {
  createQuery,
  createJsonQuery,
  MappingError,
  isTimeoutError,
  isMappingError,
  type ErrorOf,
} from 'effector-refetch';

declare const value: unknown;
if (isMappingError(value)) {
  const mapping: MappingError = value;
  const stage: 'mapParams' | 'mapData' = mapping.stage;
  // @ts-expect-error a mapper can throw any value
  const cause: Error = mapping.cause;
  // @ts-expect-error the stage cannot be reassigned
  mapping.stage = 'mapParams';
}
// @ts-expect-error mapError preserves the classified error when it throws
new MappingError('mapError');

const query = createQuery({
  effect: createEffect<number, number, { code: number }>(),
  mapParams: (key: string) => +key,
  mapData: ({ result }) => String(result),
  mapError: ({ error }) => (isMappingError(error) ? error.stage : isTimeoutError(error) ? 0 : error.code),
});
type Failure = ErrorOf<typeof query>;
const stage: Failure = 'mapData';
const domain: Failure = 404;
// @ts-expect-error the inferred result is a number or one of the two stages
const unknownStage: Failure = 'transform';

createJsonQuery({
  request: { url: '/items' },
  mapError: ({ error }) => (isMappingError(error) ? error.stage : error.status),
});
