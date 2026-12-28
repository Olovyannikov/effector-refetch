// Inputs supplied by the app or an earlier example. Recipe blocks import the public APIs themselves.
import type { Effect, EventCallable, Scope, Store } from 'effector';
import type { Barrier, InfiniteQuery, Mutation, Query, QueryFactory } from 'effector-refetch';

import type { Draft, Todo } from '../examples/optimistic-todos.js';

type ListTodo = Todo & { done: boolean };

declare global {
  const scope: Scope;
  const api: QueryFactory;
  const todos: Query<void, Todo[], Error>;
  const fetchTodosFx: Effect<void, Todo[]>;
  const fetchProfileFx: Effect<void, { name: string }>;
  const firstTodo: ListTodo;
  const newTodo: ListTodo;
  const todosQuery: Query<void, ListTodo[], Error>;
  const todosInfinite: InfiniteQuery<void, number, { items: ListTodo[] }>;
  const toggleTodoMutation: Mutation<number, ListTodo, Error>;
  const deleteTodoMutation: Mutation<number, void, Error>;
  const renameFx: Effect<{ id: number; text: string }, Todo>;
  const createTodoList: typeof import('../examples/optimistic-todos.js').createTodoList;
  function fetchTodos(): Promise<Todo[]>;
  function addTodoOnServer(draft: Draft): Promise<Todo>;

  const fetchItemFx: Effect<number, { id: number }>;
  const fetchStatsFx: Effect<void, { visitors: number }>;
  const fetchUserFx: Effect<number, { id: number }>;
  const $locale: Store<string>;
  const searchQuery: Query<string, string[], Error>;
  const showToastFx: Effect<string, void>;
  const userQuery: Query<number, { id: number }, Error>;
  const settingsQuery: Query<void, { theme: string }, Error>;
  const dashboardQuery: Query<{ id: number; theme: string }, string, Error>;
  const userRoute: {
    opened: EventCallable<{ params: { id: string } }>;
    closed: EventCallable<void>;
  };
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

// @effector/router-paths 1.1.0 ships a Vitest augmentation whose test-only
// CustomMatchers base is missing. Supply no extra matchers to the recipe check.
declare module 'vitest' {
  type CustomMatchers<T> = Record<never, T>;
}
