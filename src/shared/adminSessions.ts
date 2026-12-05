export const SESSION_RECENT_MINUTES = 5;
export const ADMIN_SESSION_ACTIONS = ['LOGIN', 'LOGOUT', 'LOGIN_FAILED', 'SESSIONS_REVOKED'] as const;
export type AdminSessionAction = typeof ADMIN_SESSION_ACTIONS[number];

export interface AdminActiveSessionUser {
  userId: string;
  name: string;
  stationId?: string;
  devices: number;
  lastSeenAt: string;
  activeNow: boolean;
  canRevoke: boolean;
}

export interface AdminSessionHistoryItem {
  id: string;
  userId: string;
  name: string;
  stationId?: string;
  action: AdminSessionAction;
  at: string;
  actorName?: string;
}

export interface AdminSessions {
  generatedAt: string;
  recentWithinMinutes: number;
  signedInCount: number;
  activeNowCount: number;
  deviceCount: number;
  active: { items: AdminActiveSessionUser[]; total: number };
  history: { items: AdminSessionHistoryItem[]; total: number };
}
