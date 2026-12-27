/** Run with npx tsx examples/infinite-pokeapi.ts */
import { allSettled, fork } from 'effector';
import { createPokedex } from './pokedex';

const PAGE_SIZE = 5;
const pokedex = createPokedex(PAGE_SIZE);

async function main() {
  const scope = fork();

  const first = allSettled(pokedex.start, { scope, params: undefined });
  console.log('initial loading:', scope.getState(pokedex.$isInitialLoading)); // true — skeleton
  await first;
  log(scope);

  const more = allSettled(pokedex.fetchNext, { scope });
  // pages already on screen stay visible; only the bottom spinner shows
  console.log('fetching next page:', scope.getState(pokedex.$isFetchingNextPage)); // true
  console.log('initial loading:', scope.getState(pokedex.$isInitialLoading)); // false
  await more;
  log(scope);

  await allSettled(pokedex.fetchNext, { scope });
  log(scope);

  function log(s: typeof scope) {
    const error = s.getState(pokedex.$error);
    if (error) throw error;
    const pages = s.getState(pokedex.$pages);
    const names = pages.flatMap((p) => p.results.map((r) => r.name));
    console.log(
      `pages=${pages.length} loaded=${names.length}/${pages[0]?.count} ` +
        `hasNext=${s.getState(pokedex.$hasNextPage)} last=${JSON.stringify(names.slice(-PAGE_SIZE))}`,
    );
  }
}

main().catch((e) => console.error('demo failed:', e));
