import { createRequestFx, RequestError } from 'effector-refetch';

interface GraphqlResponse<Data> {
  data?: Data | null;
  errors?: Array<{ message: string }>;
}

export function graphql<Data extends object, Vars = Record<string, never>>(
  endpoint: string,
  document: string,
) {
  return createRequestFx<Vars, Data>(async (variables, { signal }) => {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: document, variables }),
      signal,
    });
    if (!res.ok) {
      throw new RequestError(`HTTP ${res.status}`, {
        status: res.status,
        data: await res.json().catch(() => null),
      });
    }
    const body: GraphqlResponse<Data> | null = await res.json();
    if (body?.errors?.length) {
      throw new RequestError(body.errors[0].message, { data: body.errors });
    }
    if (!body?.data || typeof body.data !== 'object' || Array.isArray(body.data)) {
      throw new RequestError('Missing GraphQL data');
    }
    return body.data;
  });
}
