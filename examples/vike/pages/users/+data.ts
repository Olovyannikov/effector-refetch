import { allSettled, fork, serialize } from 'effector';
import { $queryServer } from 'effector-refetch';
import type { PageContextServer } from 'vike/types';
import { listOpened } from '../../src/model.js';

export async function data({ urlParsed }: PageContextServer) {
  const scope = fork({ values: [[$queryServer, true]] });
  await allSettled(listOpened, { scope, params: urlParsed.search.q ?? '' });
  return { values: serialize(scope) };
}
