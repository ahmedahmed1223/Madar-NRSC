import { episodeOgrafIsEditable, sameApprovedOgrafReference, type ApprovedOgrafReference } from '../shared/ografStory';
import type { Episode } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { approvedOgrafReferenceSchema, canAttachApprovedOgraf } from './graphicsStudioDraftsRouter';
import { moduleAllowed } from './moduleAccess';
import { SyncReject } from './syncStampers';

type ScopedEpisode = Episode & { ownerStationId?: string; deletedAt?: string };
const unavailable = 'لا يتاح إصدار قالب الجرافيك المعتمد في نطاق هذه الحلقة.';

export function checkEpisodeGraphics(db: NewsroomDatabase, auth: AuthContext, enabled: boolean,
  before: ScopedEpisode | null, after: ScopedEpisode) {
  const moving = before?.programId !== after.programId || before?.stationId !== after.stationId ||
    before?.ownerStationId !== after.ownerStationId || Boolean(before?.deletedAt);
  const introduced: ApprovedOgrafReference[] = [];
  let changed = false;
  for (const key of ['rundown', 'rundownSegments'] as const) {
    const prior = new Map((Array.isArray(before?.[key]) ? before[key] : []).filter(row => row?.approvedOgraf != null)
      .map(row => [row.id, row.approvedOgraf]));
    const current = Array.isArray(after[key]) ? after[key] : [];
    const seen = new Set<string>();
    for (const row of current) {
      if (row?.approvedOgraf == null) continue;
      const parsed = approvedOgrafReferenceSchema.safeParse(row.approvedOgraf);
      if (!parsed.success || typeof row.id !== 'string' || !row.id || seen.has(row.id)) {
        throw new SyncReject('INVALID', 'مرجع قالب الجرافيك للفقرة غير صالح.');
      }
      seen.add(row.id);
      if (moving || !sameApprovedOgrafReference(prior.get(row.id), parsed.data)) introduced.push(parsed.data);
      prior.delete(row.id);
    }
    if (prior.size) changed = true;
  }
  if (!changed && !introduced.length) return;
  if (before && !auth.can('episodes.edit') && !auth.can('rundown.edit')) throw new SyncReject('FORBIDDEN', unavailable);
  if ((before && !episodeOgrafIsEditable(before.status)) || !episodeOgrafIsEditable(after.status) ||
    ['LIVE', 'RUNNING', 'PAUSED'].includes(String(db.getRow('onAir', after.id)?.d.status))) {
    throw new SyncReject('INVALID', 'يمكن تغيير قالب الجرافيك في مرحلة إعداد الحلقة فقط.');
  }
  if (!introduced.length) return;
  const program = typeof after.programId === 'string' ? db.getRow('programs', after.programId)?.d : null;
  if (!enabled || !program || program.deletedAt) throw new SyncReject('FORBIDDEN', unavailable);
  // Only the already stored programme may set this scope; an episode payload
  // may narrow or confirm that scope, not supply a missing programme station.
  const stationId = program.stationId || program.ownerStationId;
  const bindings = [program.stationId, program.ownerStationId, after.stationId, after.ownerStationId]
    .filter(value => value != null && value !== '');
  if (!stationId || bindings.some(value => value !== stationId) || !moduleAllowed(auth, 'programmes', stationId) ||
    auth.moduleScopeAllowed?.('programmes', stationId) === false ||
    introduced.some(ref => !canAttachApprovedOgraf(db, auth, ref, { stationId }))) {
    throw new SyncReject('FORBIDDEN', unavailable);
  }
}
