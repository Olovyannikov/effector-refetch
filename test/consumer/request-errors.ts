import { isHttpError, isRequestError, isTimeoutError, type RequestErrorKind } from 'effector-refetch';

declare const error: unknown;
declare function expectAssignable<T>(value: T): void;
if (isRequestError(error)) {
  expectAssignable<RequestErrorKind>(error.kind);
  expectAssignable<number | undefined>(error.retryAfterMs);
  // @ts-expect-error the server delay is read-only
  error.retryAfterMs = 0;
  expectAssignable<'http' | 'network' | 'timeout' | 'parse' | 'body' | 'request'>(error.kind);
  // @ts-expect-error a request failure need not have an HTTP response
  expectAssignable<number>(error.status);
  // @ts-expect-error the classification is read-only
  error.kind = 'network';
}
if (isHttpError(error)) {
  expectAssignable<'http'>(error.kind);
  expectAssignable<number>(error.status);
}
if (isHttpError(error, 404)) expectAssignable<404>(error.status);
if (isHttpError(error, (status) => status >= 500)) expectAssignable<number>(error.status);
if (isTimeoutError(error)) {
  expectAssignable<'timeout'>(error.kind);
  expectAssignable<'timeout'>(error.reason);
}
