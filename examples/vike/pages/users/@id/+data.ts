import { allSettled, fork, serialize } from 'effector';
import { $queryServer } from 'effector-refetch';
import { render } from 'vike/abort';
import type { PageContextServer } from 'vike/types';
import { detail, detailOpened } from '../../../src/model.js';

export async function data({ routeParams }: PageContextServer) {
  const id = Number(routeParams.id);
  if (!Number.isSafeInteger(id) || id < 1) throw render(404);

  const scope = fork({ values: [[$queryServer, true]] });
  await allSettled(detailOpened, { scope, params: id });
  if (scope.getState(detail.$failed)) throw render(500);
  if (scope.getState(detail.$data) === null) throw render(404);
  return { values: serialize(scope) };
}
