// Run with npx tsx examples/polling.ts. Press Ctrl+C to stop.
import { allSettled, fork } from 'effector';
import { attachQueryLogger, createQueryFactory } from 'effector-refetch';

const api = createQueryFactory({ refetchInterval: 3000, retry: 2 });
const charactersCount = api.createJsonQuery<void, { info: { count: number } }, number>({
  name: 'count',
  request: { url: 'https://rickandmortyapi.com/api/character' },
  mapData: ({ result }) => result.info.count,
});

const scope = fork();
attachQueryLogger(charactersCount, {
  scope,
  name: 'count',
  handler: (e) => console.log(`[${e.type}]`, e.params ?? '', e.durationMs != null ? `${e.durationMs}ms` : ''),
});

await allSettled(charactersCount.start, { scope });
console.log('Polling every 3s. Press Ctrl+C to stop.');
