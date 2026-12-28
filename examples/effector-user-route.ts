import { createRoute, createRouter } from '@effector/router';
import { attachToRoute, createQuery } from 'effector-refetch';

export const homeRoute = createRoute({ path: '/' });
export const userRoute = createRoute({ path: '/users/:id' });
export const router = createRouter({ routes: [homeRoute, userRoute] });

export const userQuery = createQuery({
  handler: (id: string) => ({ id, name: `user-${id}` }),
});

attachToRoute({
  route: userRoute,
  query: userQuery,
  mapParams: ({ params }) => params.id,
});
