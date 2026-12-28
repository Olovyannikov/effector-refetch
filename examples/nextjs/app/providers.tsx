'use client';

import type { ReactNode } from 'react';
import { EffectorNext } from '@effector/next';

export function Providers({ values, children }: { values?: Record<string, unknown>; children: ReactNode }) {
  return <EffectorNext values={values}>{children}</EffectorNext>;
}
