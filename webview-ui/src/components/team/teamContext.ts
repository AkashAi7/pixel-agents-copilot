import { createContext, useContext } from 'react';

import type { FactoryRun, FactoryState } from '../../../../shared/factory.js';
import type { Author, Command } from './model.js';
import { ENGINEERS, LEAD } from './model.js';

export type Target = { kind: 'team' } | { kind: 'ticket'; taskId: string };

export interface TeamContextValue {
  state: FactoryState | undefined;
  run: FactoryRun | null;
  pending: boolean;
  command: Command;
  workerPalette: (worker: number) => { palette: number; hueShift: number };
  leadPalette: number;
  openTicket: (taskId: string) => void;
  messageTicket: (taskId: string) => void;
}

export const TeamContext = createContext<TeamContextValue | null>(null);

export function useTeam(): TeamContextValue {
  const value = useContext(TeamContext);
  if (!value) throw new Error('TeamContext missing');
  return value;
}

export function authorName(author: Author): string {
  switch (author.type) {
    case 'you':
      return 'You';
    case 'lead':
      return LEAD.name;
    case 'ci':
      return 'CI';
    case 'worker':
      return ENGINEERS[author.worker]?.name ?? `Engineer ${author.worker}`;
  }
}
