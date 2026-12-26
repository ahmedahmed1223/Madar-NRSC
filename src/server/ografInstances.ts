import { ografInstancesSchema, ografTimingError, sameOgrafInstances, type OgrafInstance, type PrimaryTiming } from '../shared/ografInstances';
import { ografEditorialValuesMatch } from '../shared/ografEditorialFields';
import { sameApprovedOgrafReference } from '../shared/ografStory';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { approvedEditorialFieldsForTarget, isArchivedOgraf, storedEditorialOgrafEvidence } from './graphicsStudioDraftsRouter';
import { SyncReject } from './syncStampers';

type RecordWithGraphics = { ografInstances?: OgrafInstance[] };

// An absent array means "legacy client". Only an explicit [] removes all appearances.
export function normalizeInstances(before: RecordWithGraphics | null | undefined, after: RecordWithGraphics,
  durationSeconds?: number, primary?: PrimaryTiming) {
  if (!Object.hasOwn(after, 'ografInstances')) {
    if (before?.ografInstances?.length) after.ografInstances = before.ografInstances;
  } else {
    const parsed = ografInstancesSchema.safeParse(after.ografInstances);
    if (!parsed.success) throw new SyncReject('INVALID', 'راجع معرّفات عناصر الجرافيك وحقولها. يمكن إضافة ٥٠ عنصرًا لكل مادة.');
    after.ografInstances = parsed.data;
  }
  const timing = ografTimingError(after.ografInstances ?? [], durationSeconds, primary);
  if (timing) throw new SyncReject('INVALID', timing);
  return !sameOgrafInstances(before?.ografInstances, after.ografInstances);
}

export function verifyInstances(db: NewsroomDatabase, auth: AuthContext,
  target: { stationId?: unknown; ownerStationId?: unknown },
  previous: OgrafInstance[] | undefined, instances: OgrafInstance[] | undefined,
  complete: boolean, reviewAs?: Parameters<typeof storedEditorialOgrafEvidence>[4]) {
  if (!instances?.length) return;
  const station = target.stationId ?? target.ownerStationId;
  const unavailable = 'لا يتاح أحد قوالب الجرافيك لهذه المادة أو المحطة.';
  if (typeof station !== 'string' || !station || (target.ownerStationId != null && station !== target.ownerStationId)) {
    throw new SyncReject('FORBIDDEN', unavailable);
  }
  const existing = new Map((previous ?? []).map(item => [item.id, item.reference]));
  const cache = new Map<string, { archived: boolean; fields: ReturnType<typeof approvedEditorialFieldsForTarget> }>();
  for (const item of instances) {
    const ref = item.reference;
    const key = ref.candidateId + ':' + ref.revision;
    let entry = cache.get(key);
    if (!entry) {
      const fields = approvedEditorialFieldsForTarget(db, auth, ref, target) ??
        (reviewAs ? storedEditorialOgrafEvidence(db, auth, ref, station, reviewAs)?.editorialFields : null);
      entry = { archived: isArchivedOgraf(db, ref), fields: fields ?? null };
      cache.set(key, entry);
    }
    if (!entry.fields || (entry.archived && !sameApprovedOgrafReference(existing.get(item.id), ref))) {
      throw new SyncReject('FORBIDDEN', unavailable);
    }
    if (!ografEditorialValuesMatch({ mode: 'static', values: item.values }, entry.fields, complete && !item.hidden)) {
      throw new SyncReject('INVALID', 'راجع الحقول المطلوبة في عنصر الجرافيك رقم ' + (instances.indexOf(item) + 1) + '.');
    }
  }
}
