import { createEffect, scopeBind } from 'effector';
import type { Barrier } from 'effector-refetch';

export function createProtectedRequestFx(authBarrier: Barrier) {
  return createEffect(async (url: string) => {
    const lock = scopeBind(authBarrier.lock, { safe: true });
    const response = await fetch(url);
    if (response.status === 401) lock();
    if (!response.ok) throw Object.assign(new Error(response.statusText), { status: response.status });
    return response.json();
  });
}
