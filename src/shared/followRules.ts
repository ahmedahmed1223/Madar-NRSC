export const followTriggers = ['news', 'keyword', 'folder', 'message', 'reply', 'x', 'telegram', 'youtube', 'whatsapp'] as const;
export type FollowTrigger = typeof followTriggers[number];
export type FollowScope = 'personal' | 'team' | 'system';

export interface FollowChoice {
  id: string;
  label: string;
  stationId?: string;
  userIds?: string[];
  assignable?: boolean;
}

export interface FollowInput {
  name: string;
  scope: FollowScope;
  trigger: FollowTrigger;
  sourceId: string;
  condition: string;
  action: 'notify' | 'personalTask' | 'task' | 'suggest';
  recipientId: string;
  stationId: string;
  replyUserId?: string;
  minutes?: number;
}

export interface FollowCandidate {
  urgent?: boolean;
  key: string;
  at: number;
  title: string;
  link: string;
  stationId?: string;
}

export interface FollowRule extends FollowInput {
  id: string;
  version: number;
  state: 'active' | 'paused' | 'pending' | 'rejected';
  ownerName: string;
  canApprove: boolean;
  canManage: boolean;
  hits: number;
  lastAt?: string;
  sourceLabel: string;
}

export interface FollowDesk {
  scopes: FollowScope[];
  stations: FollowChoice[];
  users: FollowChoice[];
  sources: Record<FollowTrigger, FollowChoice[]>;
  rules: FollowRule[];
}
