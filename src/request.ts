import { createEffect } from 'effector';
import type { AbortableEffect } from './types';

/**
 * Side channel for the per-run AbortSignal. The engine sets it synchronously right
 * before calling the effect and the `createRequestFx` handler consumes it on its
 * first line — effector invokes handlers synchronously, so the signal survives
 * SYNCHRONOUS composition (`attach`, sync wrappers) because nothing rides inside the
 * params. A wrapper that defers the inner call past the synchronous stack (e.g. awaits
 * something before calling) loses the signal: the request still runs, just without
 * cancellation — never with a wrong signal.
 */
let pendingSignal: AbortSignal | null = null;

/** @internal Engine seam: stage the AbortSignal for the next synchronous effect call. */
export function provideAbortSignal(signal: AbortSignal): void {
  pendingSignal = signal;
}

/** @internal Consume the staged AbortSignal (also used to clear it after the call). */
export function takeAbortSignal(): AbortSignal | null {
  const signal = pendingSignal;
  pendingSignal = null;
  return signal;
}

/** A never-aborted signal for direct calls outside a query run. */
const NEVER_ABORTED = new AbortController().signal;

export interface RequestContext {
  /**
   * AbortSignal for the request. Pass it to your HTTP client (ofetch/axios).
   * The query owns the controller and aborts it on `cancel` / `reset` and when
   * a TAKE_LATEST request is superseded — so this signal fires for real.
   */
  signal: AbortSignal;
}

/** Failure stage of a normalized request. */
export type RequestErrorKind = 'http' | 'network' | 'timeout' | 'parse' | 'body' | 'request';

/** @internal Fetch Headers, AxiosHeaders or a plain response header map. */
export function readRetryAfter(response?: { headers?: unknown }): number | undefined {
  try {
    const headers = response?.headers;
    if (!headers || typeof headers !== 'object') return;
    const map = headers as Record<string, unknown>;
    const get = map.get;
    const value =
      typeof get === 'function'
        ? get.call(map, 'Retry-After')
        : map[Object.keys(map).find((key) => key.toLowerCase() === 'retry-after') ?? ''];
    if (typeof value !== 'string' && typeof value !== 'number') return;
    const raw = String(value).trim();
    if (/^\d+$/.test(raw)) return Number(raw) * 1000;
    // Date.parse alone accepts invalid delays such as "-1" and "1.5".
    // HTTP dates use GMT, including the obsolete asctime form without a zone.
    const asctime = /^[A-Za-z]{3} [A-Za-z]{3} [ \d]\d \d\d:\d\d:\d\d \d{4}$/.test(raw);
    if (
      !asctime &&
      !/^[A-Za-z]+, (?:\d{2} [A-Za-z]{3} \d{4}|\d{2}-[A-Za-z]{3}-\d{2}) \d\d:\d\d:\d\d GMT$/.test(raw)
    )
      return;
    const date = Date.parse(asctime ? raw + ' GMT' : raw);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  } catch {
    // A client header getter must not replace the original HTTP failure.
  }
}

interface RequestErrorInit {
  retryAfterMs?: number;
  status?: number;
  data?: unknown;
  reason?: unknown;
  cause?: unknown;
  /** Distinguish a failed fetch from an unclassified client or setup exception. */
  kind?: 'network' | 'request';
}

/** @internal Only these request classifications can be restored as reason markers. */
export function requestReason(reason: unknown) {
  return reason === 'timeout' || reason === 'parse' || reason === 'body' || reason === 'network'
    ? reason
    : undefined;
}

/** Normalized request error: works across ofetch (FetchError) and axios (AxiosError). */
export class RequestError extends Error {
  readonly kind: RequestErrorKind;
  /** Server-requested minimum delay in milliseconds, when supplied. */
  readonly retryAfterMs?: number;
  readonly status?: number;
  readonly data?: unknown;
  /** Legacy marker or the original exception from a request handler. */
  readonly reason?: unknown;
  /** Original exception when available. Not transferred in SSR snapshots. */
  declare readonly cause?: unknown;

  constructor(message: string, init: RequestErrorInit = {}) {
    super(message);
    this.name = 'RequestError';
    this.status = typeof init.status === 'number' ? init.status : undefined;
    this.retryAfterMs = init.retryAfterMs;
    this.data = init.data;
    this.reason = init.reason;
    this.kind = this.status != null ? 'http' : (init.kind ?? requestReason(init.reason) ?? 'request');
    if (init.cause !== undefined)
      Object.defineProperty(this, 'cause', { value: init.cause, configurable: true });
  }
}

/** @internal A 2xx response already arrived. Retrying could repeat a write. */
export class ResponseBodyError extends RequestError {
  constructor(cause: unknown, json: boolean) {
    const malformed = json && cause instanceof SyntaxError;
    super(malformed ? 'Invalid JSON response' : 'Failed to read response body', {
      reason: malformed ? 'parse' : 'body',
      cause,
    });
  }
}

/** @internal The per-attempt signal survives attach, unlike effect identity.
 * Mark only JSON writes for which fetch already returned a successful status. */
export const confirmedWrites = new WeakSet<AbortSignal>();

/** True if `e` is a normalized {@link RequestError}. */
export function isRequestError(e: unknown): e is RequestError {
  return e instanceof RequestError;
}

type HttpError<S extends number = number> = RequestError & { readonly kind: 'http'; readonly status: S };

/**
 * True if `e` is an HTTP {@link RequestError} (carries a `status`). Optionally
 * match a specific code or a predicate:
 *
 *   isHttpError(e)          // any error with a status
 *   isHttpError(e, 404)     // exactly 404
 *   isHttpError(e, (s) => s >= 500) // any 5xx
 */
export function isHttpError<S extends number>(e: unknown, status: S): e is HttpError<S>;
export function isHttpError(e: unknown, status?: number | ((status: number) => boolean)): e is HttpError;
export function isHttpError(e: unknown, status?: number | ((status: number) => boolean)): boolean {
  if (!(e instanceof RequestError) || typeof e.status !== 'number') return false;
  if (status == null) return true;
  return typeof status === 'function' ? status(e.status) : e.status === status;
}

/** A request deadline or server barrier wait expired. Narrow with {@link isTimeoutError}. */
export type TimeoutError = RequestError & { readonly kind: 'timeout'; readonly reason: 'timeout' };

/** True when a request or server barrier wait exceeded its deadline. */
export function isTimeoutError(e: unknown): e is TimeoutError {
  return e instanceof RequestError && e.kind === 'timeout';
}

export function normalizeRequestError(err: unknown): RequestError {
  return normalizeFailure(err, 'request');
}

// Client exceptions can expose lazy getters. A failing getter only removes
// that field, so the retry policy can still use a readable HTTP status.
function read<T>(field: () => T): T | undefined {
  try {
    return field();
  } catch {
    return undefined;
  }
}

/** @internal Only the fetch boundary can distinguish network failures from request setup. */
export function normalizeFailure(err: unknown, kind: 'network' | 'request'): RequestError {
  const existing = read(() => (err instanceof RequestError ? err : undefined));
  if (existing) return existing;
  const e = err as {
    message?: unknown;
    status?: number;
    statusCode?: number;
    data?: unknown;
    response?: { status?: number; data?: unknown; headers?: unknown };
  };
  const response = read(() => e?.response);
  const message = read(() => e?.message);
  return new RequestError(typeof message === 'string' ? message : 'Request failed', {
    status: read(() => response?.status) ?? read(() => e?.status) ?? read(() => e?.statusCode),
    data: read(() => response?.data) ?? read(() => e?.data),
    reason: err,
    cause: err,
    kind,
    retryAfterMs: readRetryAfter(response),
  });
}

export interface CreateRequestFxOptions {
  name?: string;
  /** Normalize thrown values into `RequestError` (default: true). If false is possible, failures are unknown. */
  normalizeErrors?: boolean;
}

type RequestHandler<Params, Response> = (params: Params, ctx: RequestContext) => Promise<Response> | Response;

/**
 * Typed request-effect factory. Wrap any HTTP client into an effector Effect:
 *
 *   const getUserFx = createRequestFx<{ id: number }, User>(
 *     ({ id }, { signal }) => ofetch(`/api/users/${id}`, { signal }),
 *   );
 *   const userQuery = createQuery({ effect: getUserFx, cache: true });
 *
 * The resulting effect is a first-class effector unit: visible in devtools, callable
 * directly (`getUserFx({ id: 1 })` — no cancellation outside a query run), usable as
 * `createQuery({ effect })` / `createMutation({ effect })` and composable with a plain
 * `attach({ source, mapParams })` — the AbortSignal travels through a synchronous side
 * channel, not inside the params, so an attach-wrapped effect stays truly cancellable.
 */
export function createRequestFx<Params = void, Response = unknown>(
  handler: RequestHandler<Params, Response>,
  options?: CreateRequestFxOptions & { normalizeErrors?: true },
): AbortableEffect<Params, Response, RequestError>;
/** When normalization can be disabled, the handler may throw any value. */
export function createRequestFx<Params = void, Response = unknown>(
  handler: RequestHandler<Params, Response>,
  options?: CreateRequestFxOptions,
): AbortableEffect<Params, Response, unknown>;
export function createRequestFx<Params = void, Response = unknown>(
  handler: RequestHandler<Params, Response>,
  options: CreateRequestFxOptions = {},
): AbortableEffect<Params, Response, unknown> {
  const { normalizeErrors = true, name } = options;
  const requestFx = createEffect<Params, Response, unknown>({
    name,
    handler: async (params) => {
      // consume the engine-staged signal BEFORE any await — effector calls handlers
      // synchronously, which is what lets the signal survive attach/wrappers
      const signal = takeAbortSignal() ?? NEVER_ABORTED;
      try {
        return await handler(params, { signal });
      } catch (err) {
        throw normalizeErrors ? normalizeRequestError(err) : err;
      }
    },
  });
  return Object.assign(requestFx, { __abortable: true as const });
}
