// Run with npx tsx examples/effector-router.ts
import { allSettled, fork } from 'effector';
import { historyAdapter } from '@effector/router';
import { createMemoryHistory } from 'history';
import { homeRoute, router, userQuery, userRoute } from './effector-user-route.js';

async function main() {
  const scope = fork();
  await allSettled(router.setHistory, {
    scope,
    params: historyAdapter(createMemoryHistory({ initialEntries: ['/users/1'] })),
  });
  console.log('opened', scope.getState(userQuery.$data));

  await allSettled(userRoute.open, { scope, params: { params: { id: '2' } } });
  console.log('updated', scope.getState(userQuery.$data));

  await allSettled(homeRoute.open, { scope, params: {} });
  console.log('closed', scope.getState(userQuery.$status));
}

main().catch(console.error);
