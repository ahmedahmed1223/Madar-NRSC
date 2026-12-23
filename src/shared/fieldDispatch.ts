import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { NewsItem } from '../types';

/** Compare only reporter input. The app regenerates eventDate and offline
 * request clocks on retry. The author and station are also verified server-side. */
export function fieldDispatchFingerprint(item: Partial<NewsItem>): string {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([
    item.id, item.authorId, item.title, item.shortTitle ?? '', item.summary,
    item.locationName ?? '', item.mediaIds ?? [], item.sourceId ?? '', item.categoryId ?? '',
    item.priority, item.keywords ?? [], item.internalNotes ?? '',
  ]))));
}
