import { chatStickerLabel, type ChatAttachment, type ChatMessage } from './chat';
import { matchesQuery } from './search';

export const CHAT_SEARCH_KINDS = ['all', 'media', 'files', 'links'] as const;
export type ChatSearchKind = typeof CHAT_SEARCH_KINDS[number];
export type ChatSearchCursor = { timestamp: string; id: string };
export interface ChatSearchPage {
  messages: ChatMessage[];
  next?: ChatSearchCursor;
}

export const isChatMedia = (attachment: ChatAttachment) => /^(image|video|audio)\//.test(attachment.mimeType);

export function chatTextParts(text: string): { text: string; href?: string }[] {
  const parts: { text: string; href?: string }[] = [];
  let offset = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"«»]+/gi)) {
    const label = match[0].replace(/[)\].,،؛!?؟]+$/, '');
    try {
      const url = new URL(label);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue;
      const start = match.index;
      if (start > offset) parts.push({ text: text.slice(offset, start) });
      parts.push({ text: label, href: url.href });
      offset = start + label.length;
    } catch {
      // Leave malformed addresses as ordinary text.
    }
  }
  if (offset < text.length) parts.push({ text: text.slice(offset) });
  return parts;
}

export function chatMessageLinks(text: string) {
  return [...new Set(chatTextParts(text).flatMap(part => part.href ? [part.href] : []))].slice(0, 12);
}

export function chatSearchMatches(message: ChatMessage, query: string, kind: ChatSearchKind): boolean {
  if (message.removedAt) return false;
  if (kind === 'media' && !message.attachments?.some(isChatMedia)) return false;
  if (kind === 'files' && !message.attachments?.some(file => !isChatMedia(file))) return false;
  if (kind === 'links' && !message.ref && !chatMessageLinks(message.text).length) return false;
  return !query || matchesQuery(query, message.text, chatStickerLabel(message.stickerId), message.userName, message.ref?.title, message.attachments?.map(file => file.name));
}
