import { isDeepStrictEqual } from 'node:util';
import { isApprover, storyContentChanged, type BulletinStory } from '../shared/bulletins';
import type { CollectionName } from '../shared/collections';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { canRead } from './policy';

const SERVER_FIELDS = new Set(['id', 'updatedAt', 'createdAt', 'writerId', 'writerName', 'approvals', 'approvedById', 'approvedByName', 'approvedAt', 'returnedById', 'returnedByName', 'returnedAt', 'mediaReview']);
const RESTORE_FIELDS = ['slug', 'type', 'storyKindId', 'anchorName', 'script', 'clipMediaId', 'clipUrl', 'clipSeconds', 'manualSeconds', 'graphics', 'ografCue', 'approvedOgraf', 'approvedOgrafUsage',
  'directorNotes', 'remoteGuest', 'knowledgeRefs', 'ografInstances'] as const satisfies readonly (keyof BulletinStory)[];

/** Changes between the form's starting revision and its submitted content. */
export function reconcileBulletinStory(base: Record<string, unknown>, current: Record<string, unknown>, incoming: Record<string, unknown>): { data: Record<string, unknown>; rankOnly: boolean } | null {
  const keys = [...new Set([...Object.keys(base), ...Object.keys(incoming)])]
    .filter(key => !SERVER_FIELDS.has(key) && (!['customFieldValues', 'approvedOgrafUsage', 'ografInstances', 'mediaTimeline', 'montageGraphicText', 'presenterNote'].includes(key) || Object.hasOwn(incoming, key)) && !isDeepStrictEqual(base[key], incoming[key]));
  const conflicts = keys.some(key => !isDeepStrictEqual(base[key], current[key]) && !isDeepStrictEqual(incoming[key], current[key]));
  // An editorial decision is about the script and sign-offs the editor actually reviewed.
  const approvalChanged = keys.includes('status') && (storyContentChanged(base, current) ||
    base.newsUpdatedAt !== current.newsUpdatedAt || !isDeepStrictEqual(base.approvals, current.approvals));
  const legacyRebind = keys.includes('approvedOgraf') && !Object.hasOwn(incoming, 'approvedOgrafUsage');
  // A template and its field values share a revision. Never combine fields
  // authored for A with a concurrently selected B, even if the keys match.
  const graphics = ['approvedOgraf', 'approvedOgrafUsage', 'ografInstances'];
  const graphicsConflict = graphics.some(key => keys.includes(key)) &&
    graphics.some(key => !isDeepStrictEqual(base[key] ?? null, current[key] ?? null)) &&
    graphics.some(key => !isDeepStrictEqual(incoming[key] ?? null, current[key] ?? null));
  // A clip trimmed by one editor must not silently bind to another editor's replacement source.
  const sources = ['clipMediaId', 'clipUrl', 'clipSeconds'];
  const sourceChanged = sources.some(key => !isDeepStrictEqual(base[key], current[key]));
  const cutChanged = !isDeepStrictEqual(base.mediaTimeline, current.mediaTimeline);
  const cutConflict = (keys.includes('mediaTimeline') && sourceChanged) || (keys.some(key => sources.includes(key)) && cutChanged);
  if (conflicts || approvalChanged || cutConflict || !isDeepStrictEqual(base.deletedAt, current.deletedAt) ||
      graphicsConflict) return null;
  const clearOldUsage = legacyRebind && current.approvedOgrafUsage != null ? { approvedOgrafUsage: null } : {};
  return { data: { ...current, ...clearOldUsage, ...Object.fromEntries(keys.map(key => [key, incoming[key]])) }, rankOnly: keys.length === 1 && keys[0] === 'rank' };
}

export function bulletinStoryVersionAccess(db: NewsroomDatabase, auth: AuthContext, bulletinId: string, storyId: string) {
  const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
  const bulletin = lookup('bulletins', bulletinId);
  const current = db.getRow('bulletinStories', storyId);
  if (!bulletin || bulletin.deletedAt || !current || current.d.deletedAt || current.d.bulletinId !== bulletin.id ||
      !canRead(auth, 'bulletinStories', current.d, lookup)) return null;
  const actor = { id: auth.user.id, canApprove: auth.can('bulletins.approve'), canEdit: auth.can('bulletins.edit'), role: auth.user.role };
  return { current, canRestore: auth.can('bulletins.manage') || bulletin.editorId === actor.id || isApprover(bulletin, actor) };
}

/** Historical material returns through the normal editorial workflow. Keep the live placement and source linkage. */
export function restoreBulletinStoryDraft(current: BulletinStory, historical: BulletinStory): BulletinStory {
  const source = current.newsId === historical.newsId ? { newsUpdatedAt: historical.newsUpdatedAt, newsSourceSnapshot: historical.newsSourceSnapshot } : {};
  return { ...current, ...Object.fromEntries(RESTORE_FIELDS.map(key => [key, historical[key]])),
    // Restoring a revision without graphics intentionally clears newer appearances.
    ografInstances: historical.ografInstances ?? [],
    mediaTimeline: historical.mediaTimeline ?? [],
    montageGraphicText: historical.montageGraphicText ?? '',
    presenterNote: historical.presenterNote ?? '',
    customFieldValues: historical.customFieldValues ?? {}, ...source, status: 'DRAFT', returnNote: current.status === 'DRAFT' ? current.returnNote : 'استعادة نسخة سابقة للمراجعة' };
}
