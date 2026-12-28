import { createEvent, createStore, sample } from 'effector';
import { createJsonQuery, fallback, isValidationError } from 'effector-refetch';

export const authorized = createEvent();
export const loggedOut = createEvent();
export const $unauthorized = createStore(true)
  .on(authorized, () => false)
  .reset(loggedOut);

export const query = createJsonQuery<void, number>({
  name: 'unread-count',
  request: { url: '/api/unread-count' },
  retry: 1,
  validate: ({ result }) => (Number.isSafeInteger(result) && result >= 0) || ['Invalid count'],
});
fallback(query, 0);
sample({ clock: loggedOut, target: query.reset });

export const recoveryReason = query.finished.recovered.map(({ originalError }) =>
  isValidationError(originalError) ? originalError.validationErrors : ['Count unavailable'],
);
