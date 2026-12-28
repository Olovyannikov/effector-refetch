// Run with npx tsx examples/form-data.ts. The echo endpoint returns its own URL.
import { allSettled, fork } from 'effector';
import { createUpload } from './upload.js';

export const uploadMutation = createUpload('https://httpbin.org/post');

async function main() {
  const scope = fork();
  const file = new Blob(['hello effector-refetch'], { type: 'text/plain' });
  const outcome = await allSettled(uploadMutation.mutateAsync, {
    scope,
    params: { file, name: 'demo.txt', tags: ['a', 'b'] },
  });
  console.log(outcome.status, outcome.value);
}

main().catch((e) => console.error('demo failed', e));
