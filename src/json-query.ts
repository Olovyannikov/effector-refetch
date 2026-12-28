import { attach, is, type Store } from 'effector';
import {
  confirmedWrites,
  createRequestFx,
  ResponseBodyError,
  normalizeFailure,
  readRetryAfter,
  RequestError,
} from './request';
import { createQuery } from './create-query';
import type { Barrier } from './barrier';
import { createMutation } from './create-mutation';
import type {
  AbortableEffect,
  CacheConfig,
  ConcurrencyStrategy,
  Mutation,
  MutationOutput,
  ExposedError,
  Query,
  QueryOutput,
  RetryConfig,
} from './types';
import type { MappingError } from './mapping-error';
import type { Contract, ParserContract, ValidationError } from './validation';

export const HTTP_METHODS = {
  GET: 'GET',
  POST: 'POST',
  PUT: 'PUT',
  PATCH: 'PATCH',
  DELETE: 'DELETE',
} as const;
export type HttpMethod = (typeof HTTP_METHODS)[keyof typeof HTTP_METHODS];

const responseFormats = ['json', 'text', 'blob', 'arrayBuffer'] as const;
/** Selects the successful response body reader. Defaults to JSON. */
export type ResponseFormat = (typeof responseFormats)[number];
type BodyFormat = Exclude<ResponseFormat, 'json'>;
// A bodyless 204/205 is null regardless of the selected reader.
type ResponseBodies = { [F in BodyFormat]: Awaited<ReturnType<Response[F]>> | null };

// Explicit result types must admit every value the selected reader can return.
type FormatFor<R> =
  | 'json'
  | (unknown extends R
      ? never
      : {
          [F in BodyFormat]: ResponseBodies[F] extends R ? F : never;
        }[BodyFormat]);

type WithResponse<Config, R> = Omit<Config, 'response'> & {
  response?: { format?: ResponseFormat; contract?: Contract<R> | ParserContract<R> };
};

type Formatted<Config, F extends BodyFormat> = Omit<Config, 'response'> & {
  response: { format: F; contract?: Contract<ResponseBodies[F]> };
};

type ValidatedJsonError = RequestError | ValidationError;
type JsonFailure = ValidatedJsonError | MappingError;
// Mapping runs after the retry/fallback decision. Recovery keeps the original
// attempt error even if mapError replaces the failure exposed to callers.
type BeforeMapping<E> = Exclude<E, MappingError>;

// Within each overload family try narrower inputs first. A trailing config
// generic would stop inferring stages for createJsonQuery<Params, Response>(...).
type Stages<E> = (MappingError extends E ? unknown : { mapData?: never }) &
  (ValidationError extends E
    ? unknown
    : { validate?: never; response?: { format?: ResponseFormat; contract?: never } });

type JsonQuery<P, R, E, M, ME, Data = M | null> = Query<
  P,
  R,
  ExposedError<E, ME>,
  M,
  Data,
  P,
  RequestError,
  BeforeMapping<E>
>;
type JsonMutation<P, R, E, M, ME> = Mutation<P, R, ExposedError<E, ME>, M, RequestError, BeforeMapping<E>>;

type FormattedQuery<P, F extends BodyFormat, E> = Formatted<
  CreateJsonQueryConfig<P, ResponseBodies[F], ResponseBodies[F], ResponseBodies[F], E, E>,
  F
> & {
  mapData?: undefined;
  mapError?: undefined;
};
type FormattedMutation<P, F extends BodyFormat, E> = Formatted<
  CreateJsonMutationConfig<P, ResponseBodies[F], ResponseBodies[F], ResponseBodies[F], E, E>,
  F
> & { mapData?: undefined; mapError?: undefined };

type Decoded<F extends ResponseFormat> = F extends BodyFormat ? ResponseBodies[F] : unknown;
type ParsedResponse<T, F extends ResponseFormat> = { response: { format?: F; contract: ParserContract<T> } };
type ParsedJsonQuery<P, T, F extends ResponseFormat, M, MappedError, E> = Omit<
  CreateJsonQueryConfig<P, Decoded<F>, M, T, MappedError, E>,
  'response'
> &
  ParsedResponse<T, F>;

type QueryValue = string | number | boolean | null | undefined;

/**
 * A request field derived from `params`, a reactive `Store` (read fork-correctly
 * per scope), or `{ source, fn }` to combine a store with params. Stores/`{source}`
 * are wired through `attach` so SSR/`fork` is honored. (A static value is allowed
 * for `url` directly.)
 */
export type Sourced<T, Params> =
  | ((params: Params) => T)
  | Store<T>
  | { source: Store<any>; fn: (source: any, params: Params) => T };

export interface JsonRequest<Params> {
  url: string | Sourced<string, Params>;
  method?: HttpMethod;
  query?: Sourced<Record<string, QueryValue | QueryValue[]>, Params>;
  body?: Sourced<unknown, Params>;
  headers?: Sourced<Record<string, string>, Params>;
}

export interface CreateJsonQueryConfig<
  Params,
  Response,
  Mapped = Response,
  Parsed = Response,
  MappedError = JsonFailure,
  Failure = JsonFailure,
> {
  request: JsonRequest<Params>;
  /** Use `format` to select the success reader before contract checks. Default: json. */
  response?: { format?: FormatFor<Response>; contract?: Contract<Parsed> | ParserContract<Parsed> };
  /** Reshape the (validated) response before it lands in `$data` — same as `createQuery`'s. */
  mapData?: (ctx: { result: Parsed; params: Params }) => Mapped;
  /** Custom validation: return true/void = ok, false or string[] = invalid — same as `createQuery`'s. */
  validate?: (ctx: { result: Parsed; params: Params }) => boolean | string[] | void;
  concurrency?: ConcurrencyStrategy | Store<ConcurrencyStrategy>;
  barrier?: Barrier;
  debug?: boolean;
  /** Transform an exposed failure without changing the request effect. */
  mapError?: (ctx: { error: Failure; params: Params }) => MappedError;
  retry?: number | RetryConfig<BeforeMapping<Failure>>;
  cache?: boolean | CacheConfig<Params>;
  enabled?: Store<boolean>;
  refetchInterval?: number | Store<number>;
  structuralSharing?: boolean;
  initialData?: NoInfer<Mapped>;
  /** Devtools label and SSR identity. Use a unique, stable name to hydrate across bundles. */
  name?: string;
}

function buildQueryString(query: Record<string, QueryValue | QueryValue[]>): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value == null) continue;
    if (Array.isArray(value)) {
      for (const v of value) if (v != null) sp.append(key, String(v));
    } else {
      sp.append(key, String(value));
    }
  }
  return sp.toString();
}

type SourcedObj<P> = { source: Store<unknown>; fn: (source: unknown, params: P) => unknown };
const isSourcedObj = <P>(v: unknown): v is SourcedObj<P> =>
  typeof v === 'object' && v != null && 'source' in v && is.store((v as SourcedObj<P>).source);

/** Resolve a request field for one run, given params and the (scoped) source value. */
function resolveField<T, P>(field: unknown, params: P, srcValue: unknown): T | undefined {
  if (field == null) return undefined;
  if (is.store(field)) return srcValue as T;
  if (isSourcedObj<P>(field)) return field.fn(srcValue, params) as T;
  if (typeof field === 'function') return (field as (p: P) => T)(params);
  return field as T; // static value (e.g. a string `url`)
}

const FIELDS = ['url', 'query', 'body', 'headers'] as const;

/**
 * Build an abort-aware request effect from a declarative `request` config. Each
 * field may be sourced from a `Store` (resolved fork-correctly via `attach`).
 * Shared by all three JSON factories. Include null in Response for 204/205.
 */
function buildRequestEffect<Params, Response>(
  request: JsonRequest<Params>,
  method: HttpMethod,
  format: ResponseFormat = 'json',
  name?: string,
): AbortableEffect<Params, Response, RequestError> {
  if (!responseFormats.includes(format)) throw new TypeError('Unsupported response format');
  // collect the Store dependencies referenced by the request fields
  const sources: Record<string, Store<unknown>> = {};
  for (const fieldName of FIELDS) {
    const f = request[fieldName] as unknown;
    if (is.store(f)) sources[fieldName] = f;
    else if (isSourcedObj(f)) sources[fieldName] = (f as SourcedObj<Params>).source;
  }
  const hasSources = Object.keys(sources).length > 0;

  // shared per-run logic: build the URL/headers/body and fetch
  const run = async (
    params: Params,
    src: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Response> => {
    const base = resolveField(request.url, params, src.url) as string;
    const qObj = resolveField(request.query, params, src.query) as
      | Record<string, QueryValue | QueryValue[]>
      | undefined;
    const qs = qObj ? buildQueryString(qObj) : '';
    const url = qs ? `${base}${base.includes('?') ? '&' : '?'}${qs}` : base;

    const hasBody = request.body != null && method !== 'GET' && method !== 'DELETE';
    const bodyVal = hasBody ? resolveField(request.body, params, src.body) : undefined;
    const headers: Record<string, string> = {
      ...(hasBody ? { 'content-type': 'application/json' } : {}),
      ...(resolveField(request.headers, params, src.headers) as Record<string, string> | undefined),
    };

    const body = hasBody ? JSON.stringify(bodyVal) : undefined;
    let res: globalThis.Response;
    try {
      res = await fetch(url, { method, headers, body, signal });
    } catch (cause) {
      if (signal.aborted) throw cause;
      throw normalizeFailure(cause, 'network');
    }
    if (!res.ok) {
      let data: unknown = null;
      let cause: unknown;
      try {
        data = await res.json();
      } catch (error) {
        cause = error;
      }
      throw new RequestError(`HTTP ${res.status} ${res.statusText}`.trim(), {
        status: res.status,
        retryAfterMs: readRetryAfter(res),
        data,
        cause,
      });
    }
    if (method !== 'GET') confirmedWrites.add(signal);
    // Effector skips undefined store updates. A bodyless success must also
    // replace previous data, so model it like a literal JSON null.
    if (res.status === 204 || res.status === 205) return null as Response;
    try {
      return (await res[format]()) as Response;
    } catch (cause) {
      if (signal.aborted) throw cause;
      throw new ResponseBodyError(cause, format === 'json');
    }
  };

  if (!hasSources) {
    return createRequestFx<Params, Response>((params, { signal }) => run(params, {}, signal), { name });
  }

  // attach injects the scoped source values at call time → fork-correct; the
  // AbortSignal flows through the side channel, so plain attach keeps cancellation
  const baseFx = createRequestFx<{ params: Params; src: Record<string, unknown> }, Response>(
    ({ params, src }, { signal }) => run(params, src, signal),
    { name },
  );
  const attachedFx = attach({
    source: sources,
    mapParams: (params: Params, src: Record<string, unknown>) => ({ params, src }),
    effect: baseFx,
  });
  return Object.assign(attachedFx, { __abortable: true as const }) as unknown as AbortableEffect<
    Params,
    Response,
    RequestError
  >;
}

/**
 * Declarative request **effect** over the global `fetch` — the reusable building
 * block behind `createJsonQuery` / `createJsonMutation`. Same `request` shape
 * (sourced fields included), abort-aware, normalized `RequestError`; returns an
 * effect you can pass anywhere (`createQuery` / `createMutation` /
 * `createInfiniteQuery` / `connectQuery`) instead of hand-writing `createRequestFx`.
 * Use the second argument's `format` to read text, Blob or ArrayBuffer instead of JSON.
 * Include `null` in a JSON Response type for endpoints that can return 204 or 205.
 *
 *   const getUserFx = createJsonRequestFx<{ id: number }, User>({
 *     url: ({ id }) => `/api/users/${id}`,
 *   });
 */
export function createJsonRequestFx<Params = void>(
  request: JsonRequest<Params>,
  options: { name?: string; format: 'text' },
): AbortableEffect<Params, string | null, RequestError>;
export function createJsonRequestFx<Params = void>(
  request: JsonRequest<Params>,
  options: { name?: string; format: 'blob' },
): AbortableEffect<Params, Blob | null, RequestError>;
export function createJsonRequestFx<Params = void>(
  request: JsonRequest<Params>,
  options: { name?: string; format: 'arrayBuffer' },
): AbortableEffect<Params, ArrayBuffer | null, RequestError>;
export function createJsonRequestFx<Params = void, F extends BodyFormat = BodyFormat>(
  request: JsonRequest<Params>,
  options: { name?: string; format: F },
): AbortableEffect<Params, ResponseBodies[F], RequestError>;
export function createJsonRequestFx<Params = void, Response = unknown>(
  request: JsonRequest<Params>,
  options?: { name?: string; format?: FormatFor<Response> },
): AbortableEffect<Params, Response, RequestError>;
export function createJsonRequestFx<Params, Response>(
  request: JsonRequest<Params>,
  options: { name?: string; format?: ResponseFormat } = {},
): AbortableEffect<Params, Response, RequestError> {
  return buildRequestEffect<Params, Response>(request, request.method ?? 'GET', options.format, options.name);
}

/** {@link CreateJsonQueryConfig} with `initialData` required and no `mapData` — non-null `$data`. */
export interface CreateJsonQueryConfigWithInitial<
  Params,
  Response,
  MappedError = JsonFailure,
  E = JsonFailure,
> extends CreateJsonQueryConfig<Params, Response, Response, Response, MappedError, E> {
  mapData?: undefined;
  initialData: Response;
}

/** {@link CreateJsonQueryConfig} with both `mapData` and `initialData` — non-null MAPPED `$data`. */
export interface CreateJsonQueryConfigWithInitialMapped<
  Params,
  Response,
  Mapped,
  MappedError = JsonFailure,
  E = JsonFailure,
> extends CreateJsonQueryConfig<Params, Response, Mapped, Response, MappedError, E> {
  mapData: (ctx: { result: Response; params: Params }) => Mapped;
  initialData: Mapped;
}

interface ParsedSeededMappedQuery {
  <P = void, T = unknown, F extends ResponseFormat = 'json', M = T, MappedError = JsonFailure>(
    config: ParsedJsonQuery<P, T, F, M, MappedError, JsonFailure> & {
      initialData: M;
      mapData: (ctx: { result: T; params: P }) => M;
    },
  ): JsonQuery<P, Decoded<F>, JsonFailure, M, MappedError, M>;
}

interface ParsedQueryOverloads<E> {
  <P = void, T = unknown, F extends ResponseFormat = 'json', M = T, MappedError = E>(
    config: Stages<E> & ParsedJsonQuery<P, T, F, M, MappedError, E> & { initialData: NoInfer<M> },
  ): JsonQuery<P, Decoded<F>, E, M, MappedError, M>;
  <P = void, T = unknown, F extends ResponseFormat = 'json', M = T, MappedError = E>(
    config: Stages<E> & ParsedJsonQuery<P, T, F, M, MappedError, E>,
  ): JsonQuery<P, Decoded<F>, E, M, MappedError>;
}

// Literal overloads preserve the exact reader when callers specify only Params.
// TypeScript would otherwise default F to the union instead of inferring it.
interface UnmappedQuery<E> {
  <Params = void>(
    config: Stages<E> & FormattedQuery<Params, 'text', E>,
  ): JsonQuery<Params, string | null, E, string | null, E>;
  <Params = void>(
    config: Stages<E> & FormattedQuery<Params, 'blob', E>,
  ): JsonQuery<Params, Blob | null, E, Blob | null, E>;
  <Params = void>(
    config: Stages<E> & FormattedQuery<Params, 'arrayBuffer', E>,
  ): JsonQuery<Params, ArrayBuffer | null, E, ArrayBuffer | null, E>;
  <Params = void, Response = unknown, MappedError = E>(
    config: Stages<E> & CreateJsonQueryConfigWithInitial<Params, Response, MappedError, E>,
  ): JsonQuery<Params, Response, E, Response, MappedError, Response>;
}

interface SeededMappedQuery<E> {
  <Params = void, F extends BodyFormat = BodyFormat, Mapped = ResponseBodies[F], MappedError = E>(
    config: Stages<E> &
      Formatted<CreateJsonQueryConfigWithInitialMapped<Params, ResponseBodies[F], Mapped, MappedError, E>, F>,
  ): JsonQuery<Params, ResponseBodies[F], E, Mapped, MappedError, Mapped>;
  <Params = void, Response = unknown, Mapped = Response, MappedError = E>(
    config: Stages<E> & CreateJsonQueryConfigWithInitialMapped<Params, Response, Mapped, MappedError, E>,
  ): JsonQuery<Params, Response, E, Mapped, MappedError, Mapped>;
}

interface GeneralQuery<E> {
  <Params = void, F extends BodyFormat = BodyFormat, Mapped = ResponseBodies[F], MappedError = E>(
    config: Stages<E> &
      Formatted<
        CreateJsonQueryConfig<Params, ResponseBodies[F], Mapped, ResponseBodies[F], MappedError, E>,
        F
      >,
  ): JsonQuery<Params, ResponseBodies[F], E, Mapped, MappedError>;
  <Params = void, Response = unknown, Mapped = Response, MappedError = E>(
    config: Stages<E> & CreateJsonQueryConfig<Params, Response, Mapped, Response, MappedError, E>,
  ): JsonQuery<Params, Response, E, Mapped, MappedError>;
}

interface JsonQueryCreator
  extends
    ParsedSeededMappedQuery,
    ParsedQueryOverloads<ValidatedJsonError>,
    ParsedQueryOverloads<JsonFailure>,
    UnmappedQuery<RequestError>,
    UnmappedQuery<ValidatedJsonError>,
    SeededMappedQuery<RequestError | MappingError>,
    SeededMappedQuery<JsonFailure>,
    GeneralQuery<RequestError>,
    GeneralQuery<ValidatedJsonError>,
    GeneralQuery<RequestError | MappingError>,
    GeneralQuery<JsonFailure> {}

/**
 * Declarative JSON query over the global `fetch` (no HTTP-client dependency).
 * Builds an abort-aware request effect + a validated query in one call. Each
 * request field may be sourced from a `Store` (fork-correct):
 *
 *   const usersQuery = createJsonQuery({
 *     request: {
 *       url: ({ id }) => `/api/users/${id}`,
 *       headers: { source: $token, fn: (token) => ({ authorization: `Bearer ${token}` }) },
 *     },
 *     response: { contract: zodContract(UserSchema) },
 *   });
 */
export const createJsonQuery: JsonQueryCreator = function createJsonQuery<
  Params = void,
  Response = unknown,
  Mapped = Response,
  MappedError = RequestError,
>(
  config: WithResponse<
    CreateJsonQueryConfig<Params, Response, Mapped, Response, MappedError, RequestError>,
    Response
  >,
): QueryOutput<Params, Response, RequestError, Mapped, MappedError> {
  const method = config.request.method ?? 'GET';
  const effectFx = buildRequestEffect<Params, Response>(
    config.request,
    method,
    config.response?.format,
    config.name,
  );

  return createQuery<Params, Response, RequestError, Mapped, MappedError>({
    effect: effectFx,
    contract: config.response?.contract,
    mapData: config.mapData,
    mapError: config.mapError,
    validate: config.validate,
    concurrency: config.concurrency,
    barrier: config.barrier,
    debug: config.debug,
    retry: config.retry,
    cache: config.cache,
    enabled: config.enabled,
    refetchInterval: config.refetchInterval,
    structuralSharing: config.structuralSharing,
    initialData: config.initialData,
    name: config.name,
  });
};

export interface CreateJsonMutationConfig<
  Params,
  Response,
  Mapped = Response,
  Parsed = Response,
  MappedError = JsonFailure,
  Failure = JsonFailure,
> {
  request: JsonRequest<Params>;
  /** Use `format` to select the success reader before contract checks. Default: json. */
  response?: { format?: FormatFor<Response>; contract?: Contract<Parsed> | ParserContract<Parsed> };
  /** Reshape the (validated) response before it lands in `$data` — same as `createMutation`'s. */
  mapData?: (ctx: { result: Parsed; params: Params }) => Mapped;
  /** Custom validation: return true/void = ok, false or string[] = invalid — same as `createMutation`'s. */
  validate?: (ctx: { result: Parsed; params: Params }) => boolean | string[] | void;
  concurrency?: ConcurrencyStrategy | Store<ConcurrencyStrategy>;
  barrier?: Barrier;
  debug?: boolean;
  /** Transform an exposed failure without changing the request effect. */
  mapError?: (ctx: { error: Failure; params: Params }) => MappedError;
  retry?: number | RetryConfig<BeforeMapping<Failure>>;
  /** Devtools label and SSR identity. Use a unique, stable name to hydrate across bundles. */
  name?: string;
}

interface ParsedMutationOverloads<E> {
  <P = void, T = unknown, F extends ResponseFormat = 'json', M = T, MappedError = E>(
    config: Stages<E> &
      Omit<CreateJsonMutationConfig<P, Decoded<F>, M, T, MappedError, E>, 'response'> &
      ParsedResponse<T, F>,
  ): JsonMutation<P, Decoded<F>, E, M, MappedError>;
}

interface UnmappedMutation<E> {
  <Params = void>(
    config: Stages<E> & FormattedMutation<Params, 'text', E>,
  ): JsonMutation<Params, string | null, E, string | null, E>;
  <Params = void>(
    config: Stages<E> & FormattedMutation<Params, 'blob', E>,
  ): JsonMutation<Params, Blob | null, E, Blob | null, E>;
  <Params = void>(
    config: Stages<E> & FormattedMutation<Params, 'arrayBuffer', E>,
  ): JsonMutation<Params, ArrayBuffer | null, E, ArrayBuffer | null, E>;
}

interface GeneralMutation<E> {
  <Params = void, F extends BodyFormat = BodyFormat, Mapped = ResponseBodies[F], MappedError = E>(
    config: Stages<E> &
      Formatted<
        CreateJsonMutationConfig<Params, ResponseBodies[F], Mapped, ResponseBodies[F], MappedError, E>,
        F
      >,
  ): JsonMutation<Params, ResponseBodies[F], E, Mapped, MappedError>;
  <Params = void, Response = unknown, Mapped = Response, MappedError = E>(
    config: Stages<E> & CreateJsonMutationConfig<Params, Response, Mapped, Response, MappedError, E>,
  ): JsonMutation<Params, Response, E, Mapped, MappedError>;
}

interface JsonMutationCreator
  extends
    ParsedMutationOverloads<ValidatedJsonError>,
    ParsedMutationOverloads<JsonFailure>,
    UnmappedMutation<RequestError>,
    UnmappedMutation<ValidatedJsonError>,
    GeneralMutation<RequestError>,
    GeneralMutation<ValidatedJsonError>,
    GeneralMutation<RequestError | MappingError>,
    GeneralMutation<JsonFailure> {}

/**
 * Declarative JSON mutation — the write-side mirror of `createJsonQuery`. Same
 * `request` shape (sourced fields included), defaults to `POST`, returns a
 * `Mutation` (no cache / refresh / stale).
 *
 *   const createUser = createJsonMutation<NewUser, User>({
 *     request: { url: 'https://api/users', body: (u) => u },
 *   });
 *   invalidate({ on: createUser, refetch: usersQuery });
 */
export const createJsonMutation: JsonMutationCreator = function createJsonMutation<
  Params = void,
  Response = unknown,
  Mapped = Response,
  MappedError = RequestError,
>(
  config: WithResponse<
    CreateJsonMutationConfig<Params, Response, Mapped, Response, MappedError, RequestError>,
    Response
  >,
): MutationOutput<Params, Response, RequestError, Mapped, MappedError> {
  const method = config.request.method ?? 'POST';
  const effectFx = buildRequestEffect<Params, Response>(
    config.request,
    method,
    config.response?.format,
    config.name,
  );

  return createMutation<Params, Response, RequestError, Mapped, MappedError>({
    effect: effectFx,
    contract: config.response?.contract,
    mapData: config.mapData,
    mapError: config.mapError,
    validate: config.validate,
    concurrency: config.concurrency,
    barrier: config.barrier,
    debug: config.debug,
    retry: config.retry,
    name: config.name,
  });
};
