import { createHash } from 'node:crypto';
import type { User } from '../types';
import type { NewsroomDatabase } from './db';
import { maxProjectFile } from './graphicsStudioProjectFile';

// Editable heads and frozen candidates share immutable bytes within one author's
// scope. The owner index is the write lock. Old inline records remain readable.
type Scope = { stationId: string; departmentId: string };
type Source = { source?: string; sha256?: string; scope?: Scope; sourceScope?: Scope };
export type Draft = Source & {
  id: string; revision: number; state: 'draft'; name: string; updatedAt: string;
  fileType?: 'project' | 'set'; projectId?: string; byteLength?: number;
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
export const summary = ({ source: _source, sha256: _hash, scope: _scope, projectId: _id, ...metadata }: Draft) => metadata;
const digest = (source: string) => createHash('sha256').update(source).digest('hex');
const sourceKey = (owner: string, item: Source & { fileType?: string }) => (item.fileType ? 'graphicsStudio.file:' : 'graphicsStudio.source:') +
  JSON.stringify([owner, (item.sourceScope ?? item.scope)?.stationId ?? '', (item.sourceScope ?? item.scope)?.departmentId ?? '', item.sha256]);

export function withSource<T extends Source>(db: NewsroomDatabase, owner: string, item: T | undefined) {
  if (!item || 'fileType' in item && item.fileType) return null;
  const source = item.source ?? db.getMeta(sourceKey(owner, item));
  return source !== null && (!item.sha256 || digest(source) === item.sha256) ? { ...item, source } : null;
}

// Keep opaque editable files out of the replicated collections. Each SQL value
// (including base64) is at most 1 MiB, even for PostgreSQL worker round trips.
const partSize = 768 * 1024;
const partKey = (key: string, index: number) => key + ':' + index;
export function readDraftFile(db: NewsroomDatabase, owner: string, draft: Draft) {
  const length = draft.byteLength;
  if (!draft.fileType || !length || !Number.isSafeInteger(length) || length < 1 || length > maxProjectFile) return null;
  const bytes = Buffer.alloc(length);
  const key = sourceKey(owner, draft);
  for (let offset = 0; offset < length; offset += partSize) {
    const part = db.getMeta(partKey(key, offset / partSize));
    if (!part || bytes.write(part, offset, 'base64') !== Math.min(partSize, length - offset)) return null;
  }
  return createHash('sha256').update(bytes).digest('hex') === draft.sha256 ? bytes : null;
}

// Separate accounting for each station. Count a byte once even when several
// drafts or certifications refer to it. Never collect frozen candidate bytes.
const stationSourceBytes = 512 * 1024 * 1024;
export function storeDraft(db: NewsroomDatabase, owner: string, drafts: Draft[], frozen: Source[], saved: Draft, bytes?: Buffer) {
  const current = drafts.find(item => item.id === saved.id);
  const next = [saved, ...drafts.filter(item => item.id !== saved.id)];
  const additions = new Map<string, string>();
  const file = saved.fileType && sourceKey(owner, saved);
  const newFile = file && !drafts.some(item => sourceKey(owner, item) === file);
  if (newFile && (!bytes || bytes.length !== saved.byteLength || !saved.sha256)) return false;
  for (const draft of next) {
    if (draft.source === undefined) continue;
    draft.scope ??= saved.scope;
    draft.sha256 = digest(draft.source);
    const key = sourceKey(owner, draft);
    if (!additions.has(key) && db.getMeta(key) === null) additions.set(key, draft.source);
  }
  const previous = current?.sha256 ? sourceKey(owner, current) : undefined;
  const obsolete = previous && ![...next, ...frozen].some(item => sourceKey(owner, item) === previous) ? previous : null;
  if (additions.size || obsolete || newFile) {
    const quota = 'graphicsStudio.bytes.station:' + (saved.scope?.stationId ?? '');
    const used = Number(db.lockMeta(quota, '0'));
    const total = [...additions.values()].reduce((sum, value) => sum + Buffer.byteLength(value), used)
      + (newFile ? bytes!.length : 0)
      - (obsolete ? current?.fileType ? current.byteLength! : Buffer.byteLength(db.getMeta(obsolete) ?? '') : 0);
    if (!Number.isSafeInteger(total) || total < 0 || total > stationSourceBytes) return false;
    db.setMeta(quota, String(total));
    for (const [key, value] of additions) db.setMeta(key, value);
    if (newFile && bytes) {
      for (let offset = 0; offset < bytes.length; offset += partSize) {
        db.setMeta(partKey(file, offset / partSize), bytes.toString('base64', offset, offset + partSize));
      }
    }
    if (obsolete && current?.fileType) {
      for (let offset = 0; offset < current.byteLength!; offset += partSize) db.deleteMeta(partKey(obsolete, offset / partSize));
    } else if (obsolete) db.deleteMeta(obsolete);
  }
  db.setMeta(ownerKey(owner), JSON.stringify(next.map(({ source: _source, ...entry }) => entry)));
  return true;
}
