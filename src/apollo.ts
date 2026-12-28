/**
 * Apollo Client interop (`effector-refetch/apollo`).
 *
 * `apolloHandler` builds a handler backed by `client.query`, so Apollo's
 * normalized cache and links apply — while the query keeps the full
 * effector-refetch surface. Useful for incremental migration off Apollo (or
 * for living with both during a transition).
 *
 * The client shape is structural (no dependency on `@apollo/client`) and read
 * lazily via `getClient`, so per-fork clients work.
 */

/** Structural interface for clients with a generic, data-bearing query result. */
export interface ApolloClientLike {
  query<Data>(options: {
    query: unknown;
    variables?: Record<string, unknown>;
    fetchPolicy?: string;
    context?: Record<string, unknown>;
  }): Promise<{ data: Data }>;
}

// Apollo 4 overloads query by error policy. TypeScript sees Promise<unknown>
// when comparing that method structurally. Keep the existing generic client
// interface for consumers and narrow the result at the adapter boundary.
interface ApolloQueryClient {
  query(options: Parameters<ApolloClientLike['query']>[0]): Promise<unknown>;
}

export interface ApolloHandlerOptions<Params> {
  /** A GraphQL document (from `gql`), or a function producing one per params. */
  document: unknown | ((params: Params) => unknown);
  /** Map public params to GraphQL variables. */
  variables?: (params: Params) => Record<string, unknown>;
  fetchPolicy?: string;
}

/**
 * Build a handler that runs a GraphQL document through Apollo:
 *
 *   const fetchUserFx = createRequestFx(
 *     apolloHandler(() => apolloClient, {
 *       document: USER_QUERY,
 *       variables: (id: number) => ({ id }),
 *     }),
 *   );
 *   const userQuery = createQuery({ effect: fetchUserFx });
 *
 * The run's AbortSignal is forwarded through Apollo's HTTP link
 * (`context.fetchOptions.signal`), so `cancel` / TAKE_LATEST abort the request.
 */
export function apolloHandler<Params, Data>(
  getClient: () => ApolloQueryClient,
  options: ApolloHandlerOptions<Params>,
): (params: Params, ctx?: { signal: AbortSignal }) => Promise<Data> {
  return async (params, ctx) => {
    const document =
      typeof options.document === 'function'
        ? (options.document as (params: Params) => unknown)(params)
        : options.document;
    const result = await getClient().query({
      query: document,
      variables: options.variables?.(params),
      fetchPolicy: options.fetchPolicy,
      context: { fetchOptions: { signal: ctx?.signal } },
    });
    if (result && typeof result === 'object') {
      if ('data' in result && result.data !== undefined) return result.data as Data;
      if ('error' in result && result.error != null) throw result.error;
    }
    throw new TypeError('Apollo query returned no data');
  };
}
