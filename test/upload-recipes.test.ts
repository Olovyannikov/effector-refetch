import { allSettled, fork, scopeBind } from 'effector';
import { afterEach, expect, it, vi } from 'vitest';
import { createUpload } from '../examples/upload';
import { $uploadProgress, uploadMutation } from '../examples/upload-progress';

const params = { file: new Blob(['test']), name: 'file.txt', tags: ['a', 'b'] };
afterEach(() => vi.unstubAllGlobals());

it('lets fetch add the multipart boundary and sends each tag separately', async () => {
  const request = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ url: '/file' }));
  vi.stubGlobal('fetch', request);
  const upload = createUpload('/upload');
  const scope = fork();
  await allSettled(upload.mutate, { scope, params });
  const [url, init] = request.mock.calls[0];
  expect(url).toBe('/upload');
  expect(init).toMatchObject({ method: 'POST', signal: expect.any(AbortSignal) });
  expect(init.headers).toBeUndefined();
  const body = init.body as FormData;
  expect(body.getAll('tags')).toEqual(params.tags);
  expect((body.get('file') as File).name).toBe('file.txt');
  expect(scope.getState(upload.$data)).toEqual({ url: '/file' });
});

it.each([
  [413, '{"url":"error"}', 'http'],
  [200, '{', 'parse'],
  [201, '{}', 'parse'],
] as const)('rejects %s with %s without replaying the POST', async (status, text, kind) => {
  const request = vi.fn(async () => new Response(text, { status }));
  vi.stubGlobal('fetch', request);
  const upload = createUpload('/upload');
  const scope = fork();
  await allSettled(upload.mutate, { scope, params });
  expect(scope.getState(upload.$status)).toBe('fail');
  expect(scope.getState(upload.$error)).toMatchObject({ kind, status: kind === 'http' ? status : undefined });
  expect(request).toHaveBeenCalledTimes(1);
});

class UploadRequest {
  upload = {
    onprogress: null as
      | null
      | ((event: { lengthComputable: boolean; loaded: number; total: number }) => void),
  };
  status = 200;
  responseText = '{"url":"/uploaded"}';
  onload: (() => void) | null = null;
  onabort: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  open = vi.fn();
  send = vi.fn();
  abort = vi.fn(() => this.onabort?.());
  report(loaded: number, total = 10) {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total });
  }
}

function setup() {
  const requests: UploadRequest[] = [];
  vi.stubGlobal(
    'XMLHttpRequest',
    class extends UploadRequest {
      constructor() {
        super();
        requests.push(this);
      }
    },
  );
  return requests;
}

it.each(['cancel', 'reset'] as const)('settles XHR on %s and isolates progress per fork', async (action) => {
  const requests = setup();
  const a = fork();
  const b = fork();
  const first = allSettled(uploadMutation.mutate, { scope: a, params });
  const second = allSettled(uploadMutation.mutate, { scope: b, params });
  const [left, right] = requests;
  left.report(4);
  right.report(6);
  right.report(0, 0);
  expect(a.getState($uploadProgress)).toBe(0.4);
  expect(b.getState($uploadProgress)).toBe(0.6);
  expect($uploadProgress.getState()).toBe(0);
  await allSettled(uploadMutation[action], { scope: a });
  await first;
  expect(left.abort).toHaveBeenCalledOnce();
  expect(left.upload.onprogress).toBeNull();
  expect(left.onload).toBeNull();
  expect(a.getState($uploadProgress)).toBe(0);
  expect(right.abort).not.toHaveBeenCalled();
  right.onload?.();
  await second;
  expect(b.getState(uploadMutation.$data)).toEqual({ url: '/uploaded' });
  expect(b.getState($uploadProgress)).toBe(0);
});

it('cancels the previous upload without letting old progress affect the new one', async () => {
  const requests = setup();
  const scope = fork();
  const start = scopeBind(uploadMutation.mutate, { scope });
  start(params);
  const old = requests[0];
  old.report(4);
  const late = old.upload.onprogress;
  start(params);
  expect(old.abort).toHaveBeenCalledOnce();
  expect(scope.getState($uploadProgress)).toBe(0);
  requests[1].report(3);
  late?.({ lengthComputable: true, loaded: 10, total: 10 });
  expect(scope.getState($uploadProgress)).toBe(0.3);
  requests[1].onload?.();
  await allSettled(scope);
  expect(scope.getState(uploadMutation.$status)).toBe('done');
});

it.each(['http', 'parse', 'network', 'timeout'] as const)('settles XHR %s failures', async (kind) => {
  const requests = setup();
  const scope = fork();
  const result = allSettled(uploadMutation.mutate, { scope, params });
  const [xhr] = requests;
  xhr.report(2);
  xhr.status = kind === 'http' ? 503 : 200;
  xhr.responseText = 'invalid';
  if (kind === 'network') xhr.onerror?.();
  else if (kind === 'timeout') xhr.ontimeout?.();
  else xhr.onload?.();
  await result;
  expect(requests).toHaveLength(1);
  expect(scope.getState(uploadMutation.$error)).toMatchObject({ kind });
  expect(scope.getState($uploadProgress)).toBe(0);
  expect(xhr.onabort).toBeNull();
});
