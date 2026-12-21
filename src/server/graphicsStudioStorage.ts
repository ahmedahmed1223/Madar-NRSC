import { createHash } from 'node:crypto';
import type { User } from '../types';
import type { NewsroomDatabase } from './db';

// Editable heads and frozen candidates share immutable bytes within one author's
// scope. The owner index is the write lock. Old inline records remain readable.
type Scope = { stationId: string; departmentId: string };
type Source = { source?: string; sha256?: string; scope?: Scope; sourceScope?: Scope };
export type Draft = Source & {
  id: string; revision: number; state: 'draft'; name: string; updatedAt: string;
  folder?: 'active' | 'archive' | 'trash'; category?: string; favorite?: boolean;
};
export const ownerKey = (owner: string) => 'graphicsStudio.drafts.owner:' + owner;
export const parseDrafts = (stored: string | null): Draft[] => stored === null ? [] : JSON.parse(stored);
export const draftScope = (user: User) => ({ stationId: user.stationId ?? '', departmentId: user.departmentId ?? '' });
export function ownsDraft(user: User, draft: Draft) {
  const scope = draftScope(user);
  return !draft.scope || draft.scope.stationId === scope.stationId && draft.scope.departmentId === scope.departmentId &&
    (!scope.stationId || !Array.isArray(user.stationScopeIds) || user.stationScopeIds.includes(scope.stationId));
}
export const summary = ({ source: _source, sha256: _hash, scope: _scope, ...metadata }: Draft) => metadata;
const digest = (source: string) => createHash('sha256').update(source).digest('hex');
const sourceKey = (owner: string, item: Source) => 'graphicsStudio.source:' +
  JSON.stringify([owner, (item.sourceScope ?? item.scope)?.stationId ?? '', (item.sourceScope ?? item.scope)?.departmentId ?? '', item.sha256]);

export function withSource<T extends Source>(db: NewsroomDatabase, owner: string, item: T | undefined) {
  if (!item) return null;
  const source = item.source ?? db.getMeta(sourceKey(owner, item));
  return source !== null && (!item.sha256 || digest(source) === item.sha256) ? { ...item, source } : null;
}

// Separate accounting for each station. Count a byte once even when several
// drafts or certifications refer to it. Never collect frozen candidate bytes.
const stationSourceBytes = 512 * 1024 * 1024;
export function storeDraft(db: NewsroomDatabase, owner: string, drafts: Draft[], frozen: Source[], saved: Draft & { source: string }) {
  const current = drafts.find(item => item.id === saved.id);
  const next = [saved, ...drafts.filter(item => item.id !== saved.id)];
  const additions = new Map<string, string>();
  for (const draft of next) {
    if (draft.source === undefined) continue;
    draft.scope ??= saved.scope;
    draft.sha256 = digest(draft.source);
    const key = sourceKey(owner, draft);
    if (!additions.has(key) && db.getMeta(key) === null) additions.set(key, draft.source);
  }
  const previous = current?.sha256 ? sourceKey(owner, current) : undefined;
  const obsolete = previous && ![...next, ...frozen].some(item => sourceKey(owner, item) === previous) ? previous : null;
  if (additions.size || obsolete) {
    const quota = 'graphicsStudio.bytes.station:' + (saved.scope?.stationId ?? '');
    const used = Number(db.lockMeta(quota, '0'));
    const bytes = [...additions.values()].reduce((sum, value) => sum + Buffer.byteLength(value), used)
      - (obsolete ? Buffer.byteLength(db.getMeta(obsolete) ?? '') : 0);
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > stationSourceBytes) return false;
    db.setMeta(quota, String(bytes));
    for (const [key, value] of additions) db.setMeta(key, value);
    if (obsolete) db.deleteMeta(obsolete);
  }
  db.setMeta(ownerKey(owner), JSON.stringify(next.map(({ source: _source, ...entry }) => entry)));
  return true;
}
