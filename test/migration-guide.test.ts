import { allSettled, createWatch, fork } from 'effector';
import { expect, it, vi } from 'vitest';
import { $unauthorized, authorized, loggedOut, query, recoveryReason } from '../examples/migration-model';
import '../examples/migration-operators';

it('keeps a blocked read in its fork and reports a validation fallback separately from success', async () => {
  const request = vi.fn().mockResolvedValueOnce(-1).mockResolvedValueOnce(7);
  const scope = fork({ handlers: [[query.effect, request]] });
  const other = fork();
  const recovered = vi.fn();
  const done = vi.fn();
  createWatch({ unit: recoveryReason, scope, fn: recovered });
  createWatch({ unit: query.finished.done, scope, fn: done });

  const pending = allSettled(query.startAsync, { scope });
  expect(request).not.toHaveBeenCalled();
  expect(scope.getState(query.$state)).toMatchObject({ inFlight: 1, pending: true, fetching: false });
  await allSettled(authorized, { scope });
  expect(await pending).toEqual({ status: 'done', value: 0 });
  expect(request).toHaveBeenCalledTimes(1);
  expect(recovered).toHaveBeenCalledTimes(1);
  expect(recovered).toHaveBeenCalledWith(['Invalid count']);
  expect(done).not.toHaveBeenCalled();
  expect(scope.getState(query.$state)).toMatchObject({ status: 'done', data: 0, recovered: true });

  await allSettled(query.start, { scope });
  expect(done).toHaveBeenCalledTimes(1);
  expect(done).toHaveBeenCalledWith({ params: undefined, result: 7 });
  expect(scope.getState(query.$state)).toMatchObject({ data: 7, recovered: false });
  expect(scope.getState($unauthorized)).toBe(false);
  expect(other.getState($unauthorized)).toBe(true);
  expect(other.getState(query.$state)).toMatchObject({
    status: 'initial',
    dataParams: null,
    errorParams: null,
    inFlight: 0,
    fetching: false,
    recovered: false,
  });

  await allSettled(loggedOut, { scope });
  expect(scope.getState($unauthorized)).toBe(true);
  expect(scope.getState(query.$state)).toEqual(other.getState(query.$state));
});
