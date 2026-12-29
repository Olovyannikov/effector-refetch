import { combine, createStore, sample, setStoreName, type Event, type Store } from 'effector';
import { RequestError, requestReason } from '../request';
import { MappingError } from '../mapping-error';
import { ValidationError } from '../validation';
import type { Json, ParamsSerialize, QueryStatus } from '../types';

type Options = { name?: string; sid?: string; serialize?: 'ignore' };
const local = { serialize: 'ignore' as const };

// Creation order only identifies an operation inside this copy of the library.
// An effect SID can belong to several queries with different result shapes.
const runtime = Math.random().toString(36);
let nextId = 0;

export function storeOptions(ns: string | undefined, name: string | undefined, runtimeOnly = false) {
  const evName = (suffix: string) => (ns ? ns + '.' + suffix : undefined);
  const nm = (suffix: string) => ({ name: evName(suffix) });
  const ign = (suffix: string) => ({ ...nm(suffix), ...local });
  // Private page workers never serialize. Keep anonymous keys outside er/<name>/...
  // so even names like "q1" cannot collide with generated identifiers.
  const prefix = runtimeOnly ? null : name ? `er/${name}` : `er-local/${runtime}/${++nextId}`;
  const ser = prefix == null ? ign : (suffix: string) => ({ ...nm(suffix), sid: `${prefix}/${suffix}` });
  return { nm, evName, ign, ser };
}

export function paramsStore<P>(options: Options, codec?: ParamsSerialize<P>) {
  return createStore<P | null>(null, {
    ...options,
    serialize:
      options.serialize ??
      (!codec || codec === 'ignore'
        ? codec
        : {
            write: (p) => (p === null ? null : codec.write(p)),
            read: (j: Json) => (j == null ? null : codec.read(j)),
          }),
  });
}

// Never traverse an exception, call its toJSON, or copy its response body.
// Error messages are public. Applications must redact sensitive text in mapError.
function writeError(error: unknown): Json {
  if (error == null) return null;
  if (typeof error === 'string' || typeof error === 'boolean' || typeof error === 'number') return error;
  if (error instanceof MappingError) return { name: error.name, message: error.message, stage: error.stage };
  const { name, message, status, reason, code } = error as Record<string, unknown>;
  // Only transfer classification markers. A handler can also throw a literal
  // string like "timeout", which must not turn into a timeout on hydration.
  return {
    name: typeof name === 'string' ? name : 'Error',
    message: typeof message === 'string' ? message : 'Request failed',
    status: typeof status === 'number' ? status : undefined,
    code: typeof code === 'number' || typeof code === 'string' ? code : undefined,
    reason: requestReason(error instanceof RequestError ? error.kind : reason),
  };
}

function readError(raw: Json) {
  if (!raw || typeof raw !== 'object') return raw;
  const { name, message, status, reason, code, stage } = raw as {
    stage?: string;
    name: string;
    message: string;
    status?: number;
    reason?: string;
    code?: string | number;
  };
  if (name === 'MappingError' && (stage === 'mapData' || stage === 'mapParams'))
    return new MappingError(stage, undefined, message);
  if (name === 'RequestError') return new RequestError(message, { status, reason });
  if (name === 'ValidationError') return new ValidationError([message], undefined);
  return Object.assign(new Error(message), { name, status, code });
}

export function errorStore<E>(options: Options) {
  return createStore<E | null>(null, {
    ...options,
    serialize: options.serialize ?? { write: writeError, read: (raw) => readError(raw) as E | null },
  });
}

// Only settled values have sids. Pending state and intermediate failures are
// local overlays, so a client never has to guess a status from nullable data.
export function lifecycle<E, P = unknown>(
  options: (suffix: string) => Options,
  events: {
    start: Event<unknown>;
    /** For overlapping pages the feed tracks all active requests itself. */
    pending?: Store<boolean>;
    done: Event<unknown>[];
    fail: Event<{ error: E }>;
    intermediate: Event<{ error: E; params: P }>;
    clear: Event<unknown>[];
    stop: Event<unknown>;
  },
) {
  const { start, done, fail, intermediate, clear, stop } = events;
  const statusOptions = options('$status');
  const errorOptions = options('$error');
  const $stable = createStore<QueryStatus>('initial', statusOptions)
    .on(done, () => 'done' as const)
    .on(fail, () => 'fail' as const)
    .reset(clear);
  const $failure = errorStore<E>(errorOptions)
    .on(fail, (_, { error }) => error)
    .reset([...clear, ...done]);
  const $active = createStore<{ error: E | null; params?: P } | null>(null, local)
    .on(start, () => ({ error: null }))
    .reset([...done, fail, stop]);
  // Silent SWR can outlive its view. Conversely, an opposite page may
  // still be retrying after one page has already settled.
  const $busy = events.pending ?? $active.map(Boolean);
  sample({ clock: intermediate, filter: $busy, target: $active });
  const $status = combine($stable, $busy, (status, active): QueryStatus => (active ? 'pending' : status));
  const $error = combine($failure, $active, (error, active) => (active ? active.error : error));
  if (statusOptions.name) setStoreName($status, statusOptions.name);
  if (errorOptions.name) setStoreName($error, errorOptions.name);
  return { $status, $error, $stable, $active, $failure };
}
