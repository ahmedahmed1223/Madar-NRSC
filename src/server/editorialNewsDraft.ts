import { newId } from '../shared/ids';
import { makeNewsSlug } from '../shared/newsWorkflow';
import type { AuthContext } from './auth';
import { BusinessWriteError } from './postgres/businessCommands';
import type { SyncService } from './sync';

type DraftSeed = {
  title: string;
  stationId: string | null;
  notes: string[];
  workflowComment: string;
  wire?: { id: string; sourceId: string; name: string };
};

/** Caller has reviewed and authorized the idea within the current writer transaction. */
export function createEditorialNewsDraft({ sync, auth, ip }: { sync: SyncService; auth: AuthContext; ip?: string }, seed: DraftSeed) {
  const id = newId('nws');
  const now = new Date().toISOString();
  const { title, wire } = seed;
  const result = sync.apply(auth, [{ c: 'news', id, op: 'upsert', d: {
    id, title, shortTitle: title.slice(0, 90), slug: makeNewsSlug(title, id), status: 'DRAFT',
    stationId: seed.stationId ?? undefined, wireId: wire?.id, sourceId: wire?.sourceId ?? '', sourceName: wire?.name,
    categoryId: '', authorId: auth.user.id, authorName: auth.user.fullName, priority: 'NORMAL',
    content: '', summary: '', eventDate: '', mainImageUrl: '', keywords: [], locationName: '', isBreaking: false,
    internalNotes: seed.notes.join('\n'),
    workflowLogs: [{ id: newId('log'), newsId: id, action: 'CREATED', toStatus: 'DRAFT', timestamp: now,
      changedBy: { id: auth.user.id, name: auth.user.fullName, role: auth.user.role }, comment: seed.workflowComment }],
    viewsCount: 0, createdAt: now, updatedAt: now,
  } }], ip, false)[0];
  if (result.ok === false) throw new BusinessWriteError(result.code === 'FORBIDDEN' ? 403 : 409, result.message);
  return { draftId: id, createdAt: now };
}
