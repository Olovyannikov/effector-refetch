import { useMemo, type ReactNode } from 'react';
import { fork, type serialize } from 'effector';
import { Provider } from 'effector-react';

type Props = { values: ReturnType<typeof serialize>; children: ReactNode };

export function PageScope({ values, children }: Props) {
  const scope = useMemo(() => fork({ values }), [values]);
  return <Provider value={scope}>{children}</Provider>;
}
