/** A failed query input or result transformation. The cause stays local to the current process. */
export class MappingError extends Error {
  declare readonly cause?: unknown;

  constructor(
    readonly stage: 'mapParams' | 'mapData',
    cause?: unknown,
    message = stage + ' failed',
  ) {
    super(message);
    this.name = 'MappingError';
    if (cause !== undefined) {
      Object.defineProperty(this, 'cause', { value: cause, configurable: true });
      // A custom error can throw from its message getter.
      try {
        const text = cause instanceof Error && cause.message;
        if (typeof text === 'string') this.message = text;
      } catch {
        // Keep the stage-specific message.
      }
    }
  }
}

/** Narrow an unknown failure to a parameter or result mapping error. */
export function isMappingError(error: unknown): error is MappingError {
  return error instanceof MappingError;
}
