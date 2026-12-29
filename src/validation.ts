/**
 * Response validation: contracts (schema adapters) + a plain `validate` function.
 * A failed validation turns a "successful" response into a `ValidationError`.
 */

export interface Contract<Data> {
  /** True if `raw` matches the contract. */
  isData: (raw: unknown) => boolean;
  /** Human-readable messages when it doesn't. */
  getErrorMessages: (raw: unknown) => string[];
  /** Phantom marker for the validated type (not present at runtime). */
  readonly __data?: Data;
}

/** Convert an untrusted response into the input for validate and mapData. */
export interface ParserContract<Data> {
  parse: (raw: unknown, context: { signal: AbortSignal }) => Data | Promise<Data>;
}

const defaultMessage = 'Response validation failed';

export class ValidationError extends Error {
  readonly validationErrors: string[];
  readonly value: unknown;
  declare readonly cause?: unknown;
  constructor(messages: string[], value: unknown, cause?: unknown) {
    super(messages[0] ?? defaultMessage);
    this.name = 'ValidationError';
    this.validationErrors = messages;
    this.value = value;
    if (cause !== undefined) Object.defineProperty(this, 'cause', { value: cause, configurable: true });
  }
}

/** True if `e` is a {@link ValidationError} (a failed contract / `validate`). */
export function isValidationError(e: unknown): e is ValidationError {
  return e instanceof ValidationError;
}

type Predicate<Data> = Pick<Contract<Data>, 'isData'> & Partial<Pick<Contract<Data>, 'getErrorMessages'>>;

/** Build a transforming parser or a legacy boolean contract. */
export function createContract<Data>(c: ParserContract<Data>): ParserContract<Data>;
export function createContract<Data>(c: Predicate<Data>): Contract<Data>;
export function createContract<Data>(
  c: ParserContract<Data> | Predicate<Data>,
): ParserContract<Data> | Contract<Data> {
  if ('parse' in c) return c;
  return { isData: c.isData, getErrorMessages: c.getErrorMessages ?? (() => ['Invalid data']) };
}

export function asValidationError(cause: unknown, raw: unknown): ValidationError {
  // This can run inside a sample. A secondary exception would leave the run pending.
  let message = defaultMessage;
  try {
    if (cause instanceof ValidationError) return cause;
    message = String(cause instanceof Error ? cause.message : cause);
  } catch {
    // Keep the original cause even if its message is unreadable.
  }
  return new ValidationError([message], raw, cause);
}

// The engine uses parse once. Keep the synchronous predicate API for direct
// callers of existing adapters without sharing mutable last-result state.
type Adapter<T> = Contract<T> & ParserContract<T>;
function adapter<T>(parse: (raw: unknown) => T | Promise<T>, sync = parse): Adapter<T> {
  const messages = (raw: unknown) => {
    try {
      const result = sync(raw);
      if (result instanceof Promise) {
        void result.catch(() => {});
        throw new TypeError('Async schemas require parse');
      }
      return [];
    } catch (error) {
      if (error instanceof ValidationError) return error.validationErrors;
      throw error;
    }
  };
  return { parse, isData: (raw) => messages(raw).length === 0, getErrorMessages: messages };
}

// ---- zod ----
type ZodResult<T> =
  | { success: true; data: T }
  | { success: false; error: { issues: ReadonlyArray<{ path: readonly PropertyKey[]; message: string }> } };
interface ZodLike<T> {
  safeParse: (raw: unknown) => ZodResult<T>;
  safeParseAsync?: (raw: unknown) => Promise<ZodResult<T>>;
}

export function zodContract<T>(schema: ZodLike<T>): Adapter<T> {
  const unwrap = (result: ZodResult<T>, raw: unknown) => {
    if (result.success) return result.data;
    throw new ValidationError(
      result.error.issues.map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`),
      raw,
      result.error,
    );
  };
  const sync = (raw: unknown) => unwrap(schema.safeParse(raw), raw);
  return adapter(
    schema.safeParseAsync ? async (raw) => unwrap(await schema.safeParseAsync!(raw), raw) : sync,
    sync,
  );
}

// ---- Standard Schema (zod 3.24+, valibot, arktype, ...) ----

interface StandardResult<T> {
  value?: T;
  issues?: ReadonlyArray<{ message: string; path?: ReadonlyArray<PropertyKey | { key: PropertyKey }> }>;
}
interface StandardSchemaV1<T> {
  '~standard': { validate: (value: unknown) => StandardResult<T> | Promise<StandardResult<T>> };
}

/** Support both synchronous and asynchronous Standard Schema validators. */
export function standardSchemaContract<T>(schema: StandardSchemaV1<T>): Adapter<T> {
  return adapter<T>((raw) => {
    const unwrap = (r: StandardResult<T>) => {
      if (r.issues)
        throw new ValidationError(
          r.issues.map((i) => i.message),
          raw,
        );
      return r.value as T;
    };
    const result = schema['~standard'].validate(raw);
    return 'then' in result ? Promise.resolve(result).then(unwrap) : unwrap(result);
  });
}

// ---- runtypes ----

interface RuntypeLike<T> {
  validate: (raw: unknown) => { success: true; value: T } | { success: false; message: string };
}

export function runtypesContract<T>(rt: RuntypeLike<T>): Adapter<T> {
  return adapter<T>((raw) => {
    const r = rt.validate(raw);
    if (!r.success) throw new ValidationError([r.message], raw);
    return r.value;
  });
}

// ---- io-ts ----

interface IoTsLike<T> {
  decode: (
    raw: unknown,
  ) =>
    | { _tag: 'Right'; right: T }
    | { _tag: 'Left'; left: ReadonlyArray<{ message?: string; context?: ReadonlyArray<{ key: string }> }> };
}

export function ioTsContract<T>(codec: IoTsLike<T>): Adapter<T> {
  return adapter<T>((raw) => {
    const r = codec.decode(raw);
    if (r._tag === 'Right') return r.right;
    throw new ValidationError(
      r.left.map(
        (e) =>
          e.message ??
          `Invalid value at ${
            (e.context ?? [])
              .map((c) => c.key)
              .filter(Boolean)
              .join('.') || '(root)'
          }`,
      ),
      raw,
    );
  });
}

// ---- superstruct ----

interface SuperstructLike<T> {
  validate: (
    raw: unknown,
  ) => [
    (
      | { message: string; failures?: () => Iterable<{ path: Array<string | number>; message: string }> }
      | undefined
    ),
    T | undefined,
  ];
}

export function superstructContract<T>(struct: SuperstructLike<T>): Adapter<T> {
  return adapter<T>((raw) => {
    const [error, value] = struct.validate(raw);
    if (!error) return value as T;
    const failures = error.failures ? [...error.failures()] : [];
    throw new ValidationError(
      failures.length
        ? failures.map((f) => {
            const path = f.path.join('.');
            return path ? `${path}: ${f.message}` : f.message;
          })
        : [error.message],
      raw,
      error,
    );
  });
}

// ---- typed-contracts ----

/** A typed-contracts validator: returns the value or a `ValidationError` (an `Error`). */
type TypedContractLike<T> = (valueName: string, value: unknown) => T | Error;

export function typedContract<T>(contract: TypedContractLike<T>): Adapter<T> {
  return adapter<T>((raw) => {
    const result = contract('response', raw);
    if (result instanceof Error) throw new ValidationError([result.message], raw, result);
    return result;
  });
}

// Race cancellation even when a third-party schema ignores the signal. Both
// outcomes stay observed if the underlying promise settles after cancellation.
export async function parseResponse<T>(
  contract: ParserContract<T>,
  raw: unknown,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) throw signal.reason;
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    const value = await Promise.race([contract.parse(raw, { signal }), cancelled]);
    if (value === undefined) throw new TypeError('Contract returned undefined');
    return value;
  } catch (cause) {
    throw asValidationError(cause, raw);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
