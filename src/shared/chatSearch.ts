import type { ChatAttachment, ChatMessage } from './chat';
import { matchesQuery } from './search';

export const CHAT_SEARCH_KINDS = ['all', 'media', 'files', 'links'] as const;
export type ChatSearchKind = typeof CHAT_SEARCH_KINDS[number];
export type ChatSearchCursor = { timestamp: string; id: string };
export interface ChatSearchPage {
  messages: ChatMessage[];
  next?: ChatSearchCursor;
}

export const isChatMedia = (attachment: ChatAttachment) => /^(image|video|audio)\//.test(attachment.mimeType);

export function chatMessageLinks(text: string) {
  return [...new Set((text.match(/https?:\/\/[^\s<>"«»]+/gi) ?? [])
    .map(link => link.replace(/[)\].,،؛!?؟]+$/, '')))].slice(0, 12);
}

export function chatSearchMatches(message: ChatMessage, query: string, kind: ChatSearchKind): boolean {
  if (kind === 'media' && !message.attachments?.some(isChatMedia)) return false;
  if (kind === 'files' && !message.attachments?.some(file => !isChatMedia(file))) return false;
  if (kind === 'links' && !message.ref && !chatMessageLinks(message.text).length) return false;
  return !query || matchesQuery(query, message.text, message.userName, message.ref?.title, message.attachments?.map(file => file.name));
}
