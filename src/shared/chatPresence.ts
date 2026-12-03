export interface ChatPresence {
  online: boolean;
  lastSeenAt?: string;
}

export const CHAT_PRESENCE_HEARTBEAT_MS = 60_000;
export const CHAT_PRESENCE_ONLINE_MS = 150_000;
export const CHAT_PRESENCE_POLL_MS = 30_000;
export const CHAT_PRESENCE_LIMIT = 30;
