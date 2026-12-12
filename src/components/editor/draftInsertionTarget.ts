import { createContext, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { User } from '../../types';

export type DraftTarget = RefObject<{ preview: (text: string) => boolean } | null>;

export const DraftTargetContext = createContext<{
  screen: string;
  scope: string;
  user: User;
  target: DraftTarget | null;
  select: Dispatch<SetStateAction<DraftTarget | null>>;
} | null>(null);
