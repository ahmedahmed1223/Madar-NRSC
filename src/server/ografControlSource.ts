import { z } from 'zod';
import { byRank, nextApprovalStep, type BulletinStory } from '../shared/bulletins';
import type { CollectionName, EntityRow } from '../shared/collections';
import { boundStaticOgrafSchema } from '../shared/ografEditorialFields';
import { sameApprovedOgrafReference } from '../shared/ografStory';
import type { Episode } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { canRead } from './policy';

export const controlSelection = z.strictObject({
  kind: z.enum(['bulletin', 'episode']), date: z.iso.date(),
  id: z.string().min(1).max(200).regex(/^[^<>\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+$/u),
});
export type ControlSelection = z.infer<typeof controlSelection>;
type CueRow = Pick<BulletinStory, 'id' | 'slug' | 'script' | 'approvedOgraf' | 'approvedOgrafUsage' |
  'ografInstances' | 'manualSeconds' | 'clipSeconds' | 'clipMediaId' | 'clipUrl' | 'mediaReview'> &
  Partial<Pick<BulletinStory, 'type'>> & { version: number };
type Source = {
  showId: string; title: string; rows: CueRow[];
  lookup: (collection: CollectionName, id: string) => EntityRow['d'];
};

// The broadcast date and start time are station-local wall values, like broadcastInterval().
// Never convert the selected day through midnight UTC (especially on DST changes).
export function controlSource(db: NewsroomDatabase, actor: AuthContext, show: EntityRow,
  selection?: ControlSelection): Source | null {
  const station = actor.user.stationId;
  if (!station || !show.d || show.deleted || show.d.deletedAt || show.d.id !== show.id ||
      (selection && selection.id !== show.id)) return null;
  const lookup = (collection: CollectionName, id: string) =>
    collection === show.c && id === show.id ? show.d : db.getRow(collection, id)?.d;
  if (selection?.kind !== 'episode') {
    const b = show.d;
    if (show.c !== 'bulletins' || (b.stationId ?? b.ownerStationId) !== station ||
        (b.ownerStationId != null && b.ownerStationId !== station) ||
        (selection && (selection.date !== b.date || show.id.startsWith('episode:'))) ||
        !canRead(actor, 'bulletins', b, lookup)) return null;
    const rows = db.listBulletinStories(show.id).sort((a, b) => byRank(a.d, b.d)).flatMap(row => {
      const s = row.d as BulletinStory;
      if (s.bulletinId !== show.id || s.id !== row.id || s.deletedAt || s.killed || s.floated ||
          s.status !== 'APPROVED' || !s.approvedById || !s.approvedAt || nextApprovalStep(b, s) ||
          !canRead(actor, 'bulletinStories', s, lookup)) return [];
      return [{ ...s, version: row.v }];
    });
    return { showId: show.id, title: b.title, rows, lookup };
  }

  const episode = show.d as Episode & { ownerStationId?: string };
  if (!moduleAllowed(actor, 'programmes', station) || actor.moduleScopeAllowed?.('programmes', station) === false ||
      show.c !== 'episodes' || typeof episode.broadcastDate !== 'string' ||
      episode.broadcastDate.slice(0, 10) !== selection.date ||
      !['READY_FOR_BROADCAST', 'ON_AIR'].includes(episode.status) ||
      !episode.programId || typeof episode.programId !== 'string') return null;
  const program = lookup('programs', episode.programId);
  // An episode cannot supply or override the parent programme's station.
  if (!program || program.id !== episode.programId || program.deletedAt ||
      (program.stationId || program.ownerStationId) !== station ||
      [program.stationId, program.ownerStationId, episode.stationId, episode.ownerStationId]
        .some(binding => binding != null && binding !== '' && binding !== station) ||
      !canRead(actor, 'programs', program, lookup) || !canRead(actor, 'episodes', episode, lookup)) return null;
  const segments = episode.rundown ?? episode.rundownSegments;
  if (!Array.isArray(segments)) return null;
  const rows: CueRow[] = [];
  const ids = new Set<string>();
  for (const s of segments) {
    if (!s || typeof s.id !== 'string' || !s.id.trim() || s.id.length > 512 || ids.has(s.id) ||
        (s.episodeId && s.episodeId !== show.id)) return null;
    ids.add(s.id);
    const usage = s.approvedOgrafUsage == null ? null : boundStaticOgrafSchema.safeParse(s.approvedOgrafUsage);
    if (usage && (!usage.success || !sameApprovedOgrafReference(s.approvedOgraf, usage.data.reference))) return null;
    rows.push({ id: s.id, version: show.v, slug: s.title, script: s.scriptText ?? s.script ?? '',
      manualSeconds: s.durationSeconds, approvedOgraf: s.approvedOgraf, ografInstances: s.ografInstances,
      approvedOgrafUsage: usage?.success ? { mode: 'static', values: usage.data.values } : null });
  }
  return { showId: 'episode:' + show.id, title: episode.title, rows, lookup };
}
