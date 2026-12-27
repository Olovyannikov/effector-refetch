import { allSettled, fork, serialize } from 'effector';
import { attachToAbortSignal } from 'effector-refetch';
import { characterQuery, originQuery } from './character-queries.js';

export async function loadCharacter(id: number, signal: AbortSignal) {
  const scope = fork();
  const { aborted, dispose } = attachToAbortSignal({
    signal,
    scope,
    target: [characterQuery.cancel, originQuery.cancel],
  });
  try {
    if (!aborted) await allSettled(characterQuery.start, { scope, params: id });
    return { values: serialize(scope) };
  } finally {
    dispose();
  }
}
