// Run with npx tsx examples/rick-and-morty.ts
import { allSettled, fork } from 'effector';
import { characterQuery, originQuery } from './character-queries.js';

async function main() {
  const scope = fork();
  await allSettled(characterQuery.start, { scope, params: 1 });

  if (scope.getState(characterQuery.$failed)) throw scope.getState(characterQuery.$error);
  if (scope.getState(originQuery.$failed)) throw scope.getState(originQuery.$error);
  console.log('character:', scope.getState(characterQuery.$data)?.name);
  console.log('origin:', scope.getState(originQuery.$data));
  console.log('character status:', scope.getState(characterQuery.$status));
  console.log('origin status:', scope.getState(originQuery.$status));
}

main().catch((err) => {
  console.error('demo failed:', err);
});
