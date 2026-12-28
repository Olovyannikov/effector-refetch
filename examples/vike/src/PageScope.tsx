import { useMemo, type ReactNode } from 'react';
import { fork, type serialize } from 'effector';
import { Provider } from 'effector-react';
import { useData } from 'vike-react/useData';

export function PageScope({ children }: { children: ReactNode }) {
  const { values } = useData<{ values: ReturnType<typeof serialize> }>();
  const scope = useMemo(() => fork({ values }), [values]);
  return <Provider value={scope}>{children}</Provider>;
}
