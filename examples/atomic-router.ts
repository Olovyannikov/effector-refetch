import { createHistoryRouter, createRoute } from 'atomic-router';
import { attachToRoute, createQuery } from 'effector-refetch';

export const userRoute = createRoute<{ id: string }>();
export const router = createHistoryRouter({
  routes: [{ route: userRoute, path: '/users/:id' }],
});

export const userQuery = createQuery({
  handler: (id: string) => ({ id, name: `user-${id}` }),
});

attachToRoute({
  route: userRoute,
  query: userQuery,
  mapParams: ({ params }) => params.id,
});
