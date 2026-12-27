import { createQuery } from 'effector-refetch';
import { graphql } from './graphql-client.js';

interface Country {
  name: string;
  capital: string | null;
  currency: string | null;
  emoji: string;
  languages: Array<{ name: string }>;
}

export function createCountryQuery() {
  const getCountryFx = graphql<{ country: Country | null }, { code: string }>(
    'https://countries.trevorblades.com/',
    `
      query Country($code: ID!) {
        country(code: $code) {
          name
          capital
          currency
          emoji
          languages {
            name
          }
        }
      }
    `,
  );

  return createQuery({
    effect: getCountryFx,
    cache: true,
    concurrency: 'TAKE_LATEST',
    mapData: ({ result }) => result.country,
  });
}
