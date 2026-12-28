import { allSettled, fork, serialize } from 'effector';
import { $queryServer, attachToAbortSignal, type Operation } from 'effector-refetch';
import { notFound } from '@tanstack/react-router';

export async function load<P, R>(query: Operation<P, R>, params: P, signal: AbortSignal) {
  signal.throwIfAborted();
  const scope = fork({ values: [[$queryServer, typeof window === 'undefined']] });
  const bridge = attachToAbortSignal({ signal, scope, target: query.cancel });
  try {
    const result = await allSettled(query.startAsync, { scope, params });
    signal.throwIfAborted();
    if (result.status === 'fail') throw result.value;
    if (result.value === null) throw notFound();
    return { values: serialize(scope) };
  } finally {
    bridge.dispose();
  }
}
