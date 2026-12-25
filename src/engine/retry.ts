import { isMappingError } from '../mapping-error';
import { RequestError } from '../request';
import { ValidationError } from '../validation';
import type { DelayFn, RetryConfig } from '../types';

const transientStatuses = [408, 429, 500, 502, 503, 504];

export interface RetryPolicy<E> {
  times: RetryConfig<E>['times'];
  delay: DelayFn;
  filter?: RetryConfig<E>['filter'];
  suppress: boolean;
}

// Return null for a terminal failure. A zero delay still schedules a retry.
export function retryDelay<E>(policy: RetryPolicy<E> | undefined, error: E, attempt: number): number | null {
  const request = error instanceof RequestError ? error : undefined;
  // A 2xx response already arrived. Even an explicit filter must not replay it.
  if (request?.kind === 'parse' || request?.kind === 'body') return null;
  try {
    const allowed = policy?.filter
      ? policy.filter({ error, attempt })
      : !(error instanceof ValidationError) &&
        !isMappingError(error) &&
        (request?.status == null || transientStatuses.includes(request.status));
    if (!allowed) return null;
    const ms = Math.max(request?.retryAfterMs ?? 0, policy?.delay(attempt) ?? 0);
    // Larger delays can overflow setTimeout and trigger an immediate replay.
    return ms <= 2_147_483_647 ? ms : null;
  } catch {
    // A broken user policy must still settle the caller with the original error.
    return null;
  }
}
