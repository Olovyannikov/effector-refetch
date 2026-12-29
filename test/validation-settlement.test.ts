import { allSettled, createEffect, createWatch, fork, scopeBind } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import { createContract, createMutation, createQuery, ValidationError } from '../src';

const unreadable = () =>
  Object.defineProperty(new Error(), 'message', {
    get() {
      throw new Error('inaccessible');
    },
  });

describe('validation failure settlement', () => {
  it.each(['validate', 'isData', 'parse', 'async parse'])(
    'preserves the original cause from %s',
    async (stage) => {
      const cause = unreadable();
      const fail = (): never => {
        throw cause;
      };
      const effect = createEffect<void, number>(() => 42);
      const query = createQuery({
        effect,
        validate: stage === 'validate' ? fail : undefined,
        contract:
          stage === 'validate'
            ? undefined
            : stage === 'isData'
              ? createContract<number>({ isData: fail })
              : createContract<number>({ parse: stage === 'parse' ? fail : async () => fail() }),
      });
      const scope = fork();
      const settled = vi.fn();
      createWatch({ unit: query.settled, scope, fn: settled });
      const outcome = await allSettled(query.startAsync, { scope });
      expect(outcome.status).toBe('fail');
      const error = scope.getState(query.$error);
      if (!(error instanceof ValidationError)) throw new Error('expected ValidationError');
      expect(outcome.value).toBe(error);
      expect(error.cause).toBe(cause);
      expect(error.value).toBe(42);
      expect(error.validationErrors).toEqual(['Response validation failed']);
      expect(scope.getState(query.$status)).toBe('fail');
      expect(scope.getState(query.$inFlight)).toBe(0);
      expect(scope.getState(query.$fetching)).toBe(false);
      expect(settled).toHaveBeenCalledOnce();
      expect(settled.mock.calls[0][0].error).toBe(error);
    },
  );

  it('rejects both joined callers when a contract cannot produce an error message', async () => {
    const cause = Object.create(null);
    const run = vi.fn(() => 42);
    const query = createQuery({
      effect: createEffect(run),
      cache: true,
      contract: createContract<number>({
        isData: () => false,
        getErrorMessages: () => {
          throw cause;
        },
      }),
    });
    const scope = fork();
    const start = scopeBind(query.startAsync, { scope });
    const results = await Promise.allSettled([start(), start()]);
    expect(run).toHaveBeenCalledOnce();
    const error = scope.getState(query.$error);
    if (!(error instanceof ValidationError)) throw new Error('expected ValidationError');
    expect(error.cause).toBe(cause);
    for (const result of results) {
      if (result.status !== 'rejected') throw new Error('expected rejection');
      expect(result.reason).toBe(error);
    }
    expect(scope.getState(query.$inFlight)).toBe(0);
  });

  it('releases the queue after an unprintable rejection and allows the next write', async () => {
    const cause = Object.create(null);
    const write = createMutation({
      effect: createEffect((id: number) => id),
      concurrency: 'QUEUE',
      validate: ({ result }) => {
        if (result === 1) throw cause;
      },
    });
    const scope = fork();
    const run = scopeBind(write.mutateAsync, { scope });
    const outcomes = await Promise.allSettled([run(1), run(2)]);
    expect(outcomes[0].status).toBe('rejected');
    if (outcomes[0].status === 'rejected') expect(outcomes[0].reason.cause).toBe(cause);
    expect(outcomes[1]).toEqual({ status: 'fulfilled', value: 2 });
    expect(scope.getState(write.$data)).toBe(2);
    expect(scope.getState(write.$inFlight)).toBe(0);
  });

  it('rejects invalid cache writes and only recovers a validated fallback', async () => {
    const cause = Object.create(null);
    const run = vi.fn(() => -1);
    const query = createQuery({
      effect: createEffect(run),
      cache: true,
      retry: 1,
      fallback: 0,
      validate: ({ result }) => {
        if (result < 0) throw cause;
      },
    });
    const scope = fork();
    const write = scopeBind(query.cache.write, { scope });
    await expect(write({ params: undefined, value: -1 })).rejects.toBeInstanceOf(ValidationError);
    expect(await allSettled(query.startAsync, { scope })).toEqual({ status: 'done', value: 0 });
    expect(scope.getState(query.$recovered)).toBe(true);
    expect(run).toHaveBeenCalledOnce();
    expect(await scopeBind(query.cache.read, { scope })(undefined)).toBeNull();
  });

  it('keeps existing errors and readable thrown messages', async () => {
    const expected = new ValidationError(['existing'], 42);
    for (const cause of [expected, 'invalid', new Error('invalid')]) {
      const query = createQuery({
        effect: createEffect(() => 42),
        validate: () => {
          throw cause;
        },
      });
      const result = await allSettled(query.startAsync, { scope: fork() });
      if (cause === expected) expect(result.value).toBe(expected);
      else expect(result.value).toMatchObject({ validationErrors: ['invalid'], value: 42, cause });
    }
  });
});
