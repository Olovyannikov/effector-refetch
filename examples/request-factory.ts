import { attach, type Store } from 'effector';
import { createRequestFx } from 'effector-refetch';
import { ofetch } from 'ofetch';

type RequestHeaders = Record<string, string>;
type Endpoint = {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  params?: Record<string, unknown>;
  body?: Record<string, unknown> | BodyInit;
};

export function createRequestFactory(baseURL: string, $headers: Store<RequestHeaders>) {
  return function requestFx<Params, Result>(describe: (params: Params) => Endpoint) {
    const sendFx = createRequestFx<{ params: Params; headers: RequestHeaders }, Result>(
      ({ params, headers }, { signal }) => {
        const { url, method = 'GET', params: query, body } = describe(params);
        return ofetch<Result>(url, { baseURL, method, query, body, headers, signal, retry: false });
      },
    );

    return attach({
      source: $headers,
      effect: sendFx,
      mapParams: (params: Params, headers) => ({ params, headers }),
    });
  };
}
