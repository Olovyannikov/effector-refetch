/** Run with npx tsx examples/graphql.ts */
import { fork, scopeBind } from 'effector';
import { createMutation, createQuery } from 'effector-refetch';
import { graphql } from './graphql-client';

const ENDPOINT = 'https://countries.trevorblades.com/';

// --- a query with variables ---
interface Country {
  code: string;
  name: string;
  emoji: string;
}

const getCountriesFx = graphql<{ countries: Country[] }, { continent: string }>(
  ENDPOINT,
  /* GraphQL */ `
    query Countries($continent: String!) {
      countries(filter: { continent: { eq: $continent } }) {
        code
        name
        emoji
      }
    }
  `,
);

export const countriesQuery = createQuery({ effect: getCountriesFx, cache: { staleAfter: 60_000 } });

// --- a mutation built on the very same factory (illustrative document) ---
const addReviewFx = graphql<{ addReview: { id: string } }, { code: string; stars: number }>(
  '/graphql',
  /* GraphQL */ `
    mutation AddReview($code: ID!, $stars: Int!) {
      addReview(code: $code, stars: $stars) {
        id
      }
    }
  `,
);

export const addReviewMutation = createMutation({ effect: addReviewFx });
// usage: addReviewMutation.start({ code: 'EU', stars: 5 })

async function main() {
  const scope = fork();
  const data = await scopeBind(countriesQuery.startAsync, { scope })({ continent: 'EU' });
  console.log(
    'countries:',
    data.countries.slice(0, 5).map((c) => `${c.emoji} ${c.name}`),
  );
}

main().catch((e) => console.error('demo failed:', e));
