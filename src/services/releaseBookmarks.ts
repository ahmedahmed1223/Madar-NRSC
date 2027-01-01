import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import type { Release, ReleaseItem } from '../content/whatsNew';

export const bookmarkId = (item: ReleaseItem) => item.id ?? item.text;

/** Resolve both v10.10 and interim text bookmarks. Never guess by position,
 * normalized text or screen (several entries can point at the same screen). */
export function releaseBookmarks(values: string[], releases: Release[]) {
  if (!values.length) return new Set<string>();
  const byText = new Map<string, string>();
  // Historical IDs embed a fixed 72-bit SHA-256 prefix (base64) from the exact
  // v10.10.0 UTF-8 text. Keep these IDs unchanged across later editorial edits.
  const aliases = new Map<string, string | null>();
  for (const release of releases) {
    for (const item of release.items ?? release.sections.flatMap(section => section.items)) {
      byText.set(item.text, byText.has(item.text) ? item.text : bookmarkId(item));
      if (item.id) {
        byText.set(item.id, item.id);
        const digest = item.id.split(':')[1];
        aliases.set(digest, aliases.has(digest) ? null : item.id);
      }
    }
  }
  return new Set(values.map(value => {
    if (byText.has(value)) return byText.get(value)!;
    const digest = btoa(String.fromCharCode(...sha256(utf8ToBytes(value)).subarray(0, 9)));
    return aliases.get(digest) ?? value;
  }));
}
