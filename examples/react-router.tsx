import { scopeBind, type Scope } from 'effector';
import { useLoaderData, type LoaderFunctionArgs } from 'react-router-dom';
import { attachToAbortSignal, createJsonQuery } from 'effector-refetch';

type User = { id: number; name: string };
const userQuery = createJsonQuery<number, User>({
  name: 'route-user',
  request: { url: (id) => `/api/users/${id}` },
  cache: { staleAfter: 30_000 },
  concurrency: 'TAKE_LATEST',
});

export function createUserRoute(scope: Scope) {
  const start = scopeBind(userQuery.startAsync, { scope });
  let detach: (() => void) | undefined;

  async function loader({ params, request }: Pick<LoaderFunctionArgs, 'params' | 'request'>) {
    const { signal } = request;
    signal.throwIfAborted();
    const id = Number(params.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new Response('Invalid user ID', { status: 400 });

    // Only the active navigation may cancel this scope's route query.
    detach?.();
    const { dispose } = attachToAbortSignal({ signal, scope, target: userQuery.cancel });
    detach = dispose;
    try {
      return await start(id);
    } finally {
      dispose();
      if (detach === dispose) detach = undefined;
    }
  }

  function UserPage() {
    const user = useLoaderData<typeof loader>();
    return <h1>{user.name}</h1>;
  }

  return { path: '/users/:id', loader, Component: UserPage };
}
