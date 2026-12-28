import { ApolloClient, gql, HttpLink, InMemoryCache } from '@apollo/client/core';
import { createStore, fork } from 'effector';
import { createQuery, createRequestFx } from 'effector-refetch';
import { apolloHandler } from 'effector-refetch/apollo';

type User = { id: string; name: string };
const $client = createStore<ApolloClient | null>(null, { serialize: 'ignore' });

export function createUserScope(
  client = new ApolloClient({ cache: new InMemoryCache(), link: new HttpLink({ uri: '/graphql' }) }),
) {
  return fork({ values: [[$client, client]] });
}

function getClient() {
  const client = $client.getState();
  if (!client) throw new Error('Use createUserScope()');
  return client;
}

export const userQuery = createQuery({
  effect: createRequestFx(
    apolloHandler<number, { user: User | null }>(getClient, {
      document: gql`
        query User($id: ID!) {
          user(id: $id) {
            id
            name
          }
        }
      `,
      variables: (id) => ({ id }),
      fetchPolicy: 'cache-first',
    }),
  ),
  mapData: ({ result }) => result.user,
});
