import { canonicalMessageChannel, parseChannel } from './chat';
import { ENTITY_ID_PATTERN } from './collections';
import type { Department } from './departments';

export interface ChatInboxPreferences {
  pinned: string[];
  archived: string[];
  saved?: string[];
  sharePresence?: boolean;
}

export const EMPTY_CHAT_INBOX: ChatInboxPreferences = { pinned: [], archived: [] };
export const MAX_CHAT_INBOX_CHANNELS = 200;
export type ChatInboxAction = 'pin' | 'unpin' | 'archive' | 'restore';

export function sanitizeChatInbox(value: unknown, departments?: readonly Department[]): ChatInboxPreferences {
  if (!value || typeof value !== 'object') return EMPTY_CHAT_INBOX;
  const prefs = value as Partial<ChatInboxPreferences>;
  const channels = (items: unknown) => Array.isArray(items) ? [...new Set(items.slice(0, MAX_CHAT_INBOX_CHANNELS)
    .flatMap(item => typeof item === 'string' && parseChannel(item, departments) ? [canonicalMessageChannel(item)] : []))] : [];
  const archived = channels(prefs.archived);
  const hidden = new Set(archived);
  const saved = Array.isArray(prefs.saved) ? [...new Set(prefs.saved.slice(0, MAX_CHAT_INBOX_CHANNELS)
    .filter(id => typeof id === 'string' && ENTITY_ID_PATTERN.test(id)))]: [];
  return { pinned: channels(prefs.pinned).filter(channel => !hidden.has(channel)), archived, ...(saved.length ? { saved } : {}), ...(prefs.sharePresence === false ? { sharePresence: false } : {}) };
}

export function updateChatInbox(prefs: ChatInboxPreferences, channel: string, action: ChatInboxAction): ChatInboxPreferences {
  const pinned = prefs.pinned.filter(item => item !== channel);
  const archived = prefs.archived.filter(item => item !== channel);
  if (action === 'pin') return { ...prefs, pinned: [channel, ...pinned], archived };
  if (action === 'archive') return { ...prefs, pinned, archived: [channel, ...archived] };
  return action === 'unpin' ? { ...prefs, pinned } : { ...prefs, archived };
}
