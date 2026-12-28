import { createEvent, createStore, scopeBind } from 'effector';
import { createMutation, createRequestFx, RequestError } from 'effector-refetch';
import { checkStatus, uploadBody, uploadResult, type Upload } from './upload.js';

const progress = createEvent<number>();
const uploadFx = createRequestFx(async (input: Upload, { signal }) => {
  const report = scopeBind(progress, { safe: true });
  const xhr = new XMLHttpRequest();
  const abort = () => xhr.abort();

  try {
    await new Promise<void>((resolve, reject) => {
      xhr.upload.onprogress = (e) => {
        if (!signal.aborted && e.lengthComputable && e.total > 0) report(e.loaded / e.total);
      };
      xhr.onload = () => resolve();
      xhr.onerror = () => reject(new RequestError('Network error', { kind: 'network' }));
      xhr.ontimeout = () => reject(new RequestError('Upload timed out', { reason: 'timeout' }));
      xhr.onabort = () => reject(signal.reason ?? new Error('Upload aborted'));
      signal.throwIfAborted();
      signal.addEventListener('abort', abort);
      xhr.open('POST', '/api/upload');
      xhr.send(uploadBody(input));
    });
    checkStatus(xhr.status);
    return uploadResult(xhr.responseText);
  } finally {
    signal.removeEventListener('abort', abort);
    xhr.upload.onprogress = null;
    xhr.onload = xhr.onerror = xhr.ontimeout = xhr.onabort = null;
  }
});

export const uploadMutation = createMutation({ effect: uploadFx, concurrency: 'TAKE_LATEST' });
export const $uploadProgress = createStore(0, { serialize: 'ignore' })
  .on(progress, (_, value) => value)
  .reset(
    uploadMutation.started,
    uploadMutation.cancel,
    uploadMutation.reset,
    uploadMutation.finished.finally,
  );
