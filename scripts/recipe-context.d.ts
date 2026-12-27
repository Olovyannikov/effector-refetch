// Inputs supplied by the app or an earlier example. Recipe blocks import the public APIs themselves.
import type { Effect, EventCallable, Store } from 'effector';
import type { Barrier, Query } from 'effector-refetch';

declare global {
  const fetchItemFx: Effect<number, { id: number }>;
  const usersQuery: Query<void, string[], Error>;
  const ordersQuery: Query<void, number[], Error>;
  const breaker: Barrier;
  const THRESHOLD: number;

  const authorized: EventCallable<void>;
  const loggedOut: EventCallable<void>;
  const authBarrier: Barrier;
  const refreshTokenFx: Effect<void, void>;
  const getProfileFx: Effect<void, { name: string }, HttpError>;
  const profile: Query<void, { name: string }, HttpError>;
  const fx: Effect<void, string>;
  const existingQuery: Query<void, string, Error>;
  const $accountId: Store<number | null>;
  const loadPostFx: Effect<{ accountId: number | null; postId: number }, { title: string }>;

  class HttpError extends Error {
    constructor(status: number);
    status: number;
  }
  type PostsPage = { items: { id: number; title: string }[]; next: number | null };
  const fetchPageFx: Effect<{ params: void; pageParam: number }, PostsPage, HttpError>;
  function postsFor(page: number): PostsPage['items'];
  function sleep(ms: number): Promise<void>;
  let token: string;
}
