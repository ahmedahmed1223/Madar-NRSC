import { episodeOgrafIsEditable, sameApprovedOgrafReference, type ApprovedOgrafReference } from '../shared/ografStory';
import { ografEditorialUsageSchema, ografEditorialValuesMatch, sameOgrafEditorialUsage, type OgrafEditorialUsage } from '../shared/ografEditorialFields';
import type { Episode } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { approvedEditorialFieldsForTarget, approvedOgrafReferenceSchema, canAttachApprovedOgraf, storedEditorialOgrafEvidence } from './graphicsStudioDraftsRouter';
import { moduleAllowed } from './moduleAccess';
import { SyncReject } from './syncStampers';
import { isArchivedOgraf } from './graphicsStudioDraftsRouter';
import { normalizeInstances, verifyInstances } from './ografInstances';
import type { OgrafInstance } from '../shared/ografInstances';

type ScopedEpisode = Episode & { ownerStationId?: string; deletedAt?: string };
const unavailable = 'لا يتاح إصدار قالب الجرافيك المعتمد في نطاق هذه الحلقة.';
const invalidFields = 'راجع حقول قالب الجرافيك المعتمد للفقرة.';
const reviewStates = new Set(['READY', 'RECORDING', 'READY_FOR_BROADCAST', 'ON_AIR']);

export function checkEpisodeGraphics(db: NewsroomDatabase, auth: AuthContext, enabled: boolean,
  before: ScopedEpisode | null, after: ScopedEpisode) {
  const moving = before?.programId !== after.programId || before?.stationId !== after.stationId ||
    before?.ownerStationId !== after.ownerStationId || Boolean(before?.deletedAt);
  const reviewing = enabled && before?.status !== after.status && reviewStates.has(after.status);
  const check: { ref: ApprovedOgrafReference; usage: OgrafEditorialUsage | null }[] = [];
  let changed = false;
  const instanceChecks: { previous?: OgrafInstance[]; current: OgrafInstance[] }[] = [];
  for (const key of ['rundown', 'rundownSegments'] as const) {
    const priorLists = new Map((Array.isArray(before?.[key]) ? before[key] : []).filter(row => row?.ografInstances?.length)
      .map(row => [row.id, row]));
    if (priorLists.size && !Object.hasOwn(after, key) && before) after[key] = before[key];
    const prior = new Map((Array.isArray(before?.[key]) ? before[key] : []).filter(row => row?.approvedOgraf != null)
      .map(row => [row.id, row]));
    const current = Array.isArray(after[key]) ? after[key] : [];
    const seen = new Set<string>();
    const rowIds = new Set<string>();
    for (const row of current) {
      if (row && (Object.hasOwn(row, 'ografInstances') || priorLists.has(row.id))) {
        if (typeof row.id !== 'string' || !row.id || rowIds.has(row.id)) throw new SyncReject('INVALID', invalidFields);
        const old = priorLists.get(row.id);
        const edited = normalizeInstances(old, row, row.durationSeconds);
        if (edited || (moving && row.ografInstances?.length)) changed = true;
        if (row.ografInstances?.length && (edited || moving || reviewing)) {
          instanceChecks.push({ previous: moving ? undefined : old?.ografInstances, current: row.ografInstances });
        }
        priorLists.delete(row.id);
      }
      if (row?.id) rowIds.add(row.id);
      if (row?.approvedOgraf == null) {
        if (row?.approvedOgrafUsage != null) throw new SyncReject('INVALID', invalidFields);
        continue;
      }
      const parsed = approvedOgrafReferenceSchema.safeParse(row.approvedOgraf);
      if (!parsed.success || typeof row.id !== 'string' || !row.id || seen.has(row.id)) {
        throw new SyncReject('INVALID', 'مرجع قالب الجرافيك للفقرة غير صالح.');
      }
      seen.add(row.id);
      const previous = prior.get(row.id);
      const samePin = sameApprovedOgrafReference(previous?.approvedOgraf, parsed.data);
      if ((!samePin || moving) && isArchivedOgraf(db, parsed.data)) throw new SyncReject('FORBIDDEN', unavailable);
      if (!Object.hasOwn(row, 'approvedOgrafUsage') && samePin && previous?.approvedOgrafUsage != null) {
        row.approvedOgrafUsage = previous.approvedOgrafUsage;
      }
      const currentUsage = row.approvedOgrafUsage ?? null;
      const previousUsage = previous?.approvedOgrafUsage ?? null;
      const { reference: suppliedReference, ...form } = currentUsage ?? {};
      const { reference: previousReference, ...previousForm } = previousUsage ?? {};
      const compatibility = samePin && currentUsage != null && previousUsage != null &&
        suppliedReference === undefined && previousReference === undefined && sameOgrafEditorialUsage(previousForm, form);
      if (currentUsage && !compatibility) {
        const pin = approvedOgrafReferenceSchema.safeParse(suppliedReference);
        if (!pin.success || !sameApprovedOgrafReference(parsed.data, pin.data)) {
          throw new SyncReject('INVALID', 'أعد إدخال حقول القالب بعد تغيير المراجعة.');
        }
      }
      const usage = currentUsage === null ? null : ografEditorialUsageSchema.safeParse(form);
      if (usage && (!usage.success || usage.data.mode !== 'static')) throw new SyncReject('INVALID', invalidFields);
      const editing = !samePin || !sameOgrafEditorialUsage(previousUsage && previousForm, currentUsage && form);
      if (editing || moving) changed = true;
      if (editing || moving || reviewing) check.push({ ref: parsed.data, usage: usage?.success ? usage.data : null });
      prior.delete(row.id);
    }
    if (prior.size || priorLists.size) changed = true;
  }
  if (!changed && !check.length && !instanceChecks.length) return;
  if (changed && before && !auth.can('episodes.edit') && !auth.can('rundown.edit')) throw new SyncReject('FORBIDDEN', unavailable);
  if (changed && ((before && !episodeOgrafIsEditable(before.status)) || !episodeOgrafIsEditable(after.status) ||
    ['LIVE', 'RUNNING', 'PAUSED'].includes(String(db.getRow('onAir', after.id)?.d.status)))) {
    throw new SyncReject('INVALID', 'يمكن تغيير قالب الجرافيك وحقوله في مرحلة إعداد الحلقة فقط.');
  }
  if (!check.length && !instanceChecks.length) return;
  const program = typeof after.programId === 'string' ? db.getRow('programs', after.programId)?.d : null;
  if (!enabled || !program || program.deletedAt) throw new SyncReject('FORBIDDEN', unavailable);
  // Only the already stored programme may set this scope; an episode payload
  // may narrow or confirm that scope, not supply a missing programme station.
  const stationId = program.stationId || program.ownerStationId;
  const bindings = [program.stationId, program.ownerStationId, after.stationId, after.ownerStationId]
    .filter(value => value != null && value !== '');
  if (!stationId || bindings.some(value => value !== stationId) || !moduleAllowed(auth, 'programmes', stationId) ||
    auth.moduleScopeAllowed?.('programmes', stationId) === false) throw new SyncReject('FORBIDDEN', unavailable);
  for (const item of instanceChecks) {
    verifyInstances(db, auth, { stationId }, item.previous, item.current, reviewing,
      reviewing && after.status === 'READY_FOR_BROADCAST' && !changed ? 'episodes.edit' : undefined);
  }
  for (const { ref, usage } of check) {
    const canAttach = canAttachApprovedOgraf(db, auth, ref, { stationId });
    const stored = !canAttach && reviewing && after.status === 'READY_FOR_BROADCAST' && !changed
      ? storedEditorialOgrafEvidence(db, auth, ref, stationId, 'episodes.edit') : null;
    if (!canAttach && !stored) throw new SyncReject('FORBIDDEN', unavailable);
    if (!usage && !reviewing) continue;
    const fields = canAttach ? approvedEditorialFieldsForTarget(db, auth, ref, { stationId }) : stored?.editorialFields;
    if ((usage && (!fields || !ografEditorialValuesMatch(usage, fields, reviewing))) ||
        (!usage && fields?.some(field => field.required))) throw new SyncReject('INVALID', invalidFields);
  }
}
