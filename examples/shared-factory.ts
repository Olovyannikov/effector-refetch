import { createEvent, createStore } from 'effector';
import { createQueryFactory, invalidate } from 'effector-refetch';
import { createRequestFactory } from './request-factory.js';

const baseURL = 'https://example.test/api';
export const setApiKey = createEvent<string>();
export const setAuthToken = createEvent<string>();
const $apiKey = createStore('', { serialize: 'ignore' }).on(setApiKey, (_, key) => key);
const $authToken = createStore('', { serialize: 'ignore' }).on(setAuthToken, (_, token) => token);

export const createCommonRequestFx = createRequestFactory(
  baseURL,
  $apiKey.map((key) => ({ 'X-API-KEY': key })),
);
export const createInternalRequestFx = createRequestFactory(
  baseURL,
  $authToken.map((token) => ({ Authorization: `Bearer ${token}` })),
);

type Product = { id: number; slug: string; title: string; likesCount: number };
type ProductsRequest = { search?: string; limit?: number };

const api = createQueryFactory({
  read: { cache: { staleAfter: 30_000 }, concurrency: 'TAKE_LATEST' },
  resetOn: setApiKey,
});

export const getProductsQuery = api.createQuery({
  effect: createCommonRequestFx<ProductsRequest, Product[]>((params) => ({ url: '/products', params })),
});

export const getProductBySlugQuery = api.createQuery({
  effect: createCommonRequestFx<string, Product>((slug) => ({
    url: `/products/by-slug/${encodeURIComponent(slug)}`,
  })),
  retry: 2,
});

export const likeProductMutation = api.createMutation({
  effect: createInternalRequestFx<number, Product>((id) => ({
    url: `/products/${id}/likes`,
    method: 'PUT',
  })),
});

export const unlikeProductMutation = api.createMutation({
  effect: createInternalRequestFx<number, { id: number }>((id) => ({
    url: `/products/${id}/likes`,
    method: 'DELETE',
  })),
});

invalidate({
  on: [likeProductMutation, unlikeProductMutation],
  refetch: [getProductsQuery, getProductBySlugQuery],
});
