import { createMutation, createRequestFx, RequestError } from 'effector-refetch';

export type Upload = { file: Blob; name: string; tags: string[] };

export function uploadBody({ file, name, tags }: Upload) {
  const body = new FormData();
  body.append('file', file, name);
  body.append('name', name);
  for (const tag of tags) body.append('tags', tag);
  return body;
}

export function checkStatus(status: number) {
  if (status < 200 || status >= 300) throw new RequestError(`HTTP ${status}`, { status });
}

export function uploadResult(text: string) {
  try {
    const data: unknown = JSON.parse(text);
    if (data && typeof data === 'object' && 'url' in data && typeof data.url === 'string') {
      return { url: data.url };
    }
  } catch (cause) {
    throw new RequestError('Invalid JSON', { reason: 'parse', cause });
  }
  throw new RequestError('Missing upload URL', { reason: 'parse' });
}

export function createUpload(url: string) {
  const effect = createRequestFx(async (input: Upload, { signal }) => {
    const response = await fetch(url, { method: 'POST', body: uploadBody(input), signal });
    checkStatus(response.status);
    return uploadResult(await response.text());
  });
  return createMutation({ effect });
}
