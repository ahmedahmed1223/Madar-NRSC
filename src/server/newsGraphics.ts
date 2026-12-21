import type { NewsItem } from '../types';
import { boundStaticOgrafSchema, ografEditorialValuesMatch, sameOgrafEditorialUsage } from '../shared/ografEditorialFields';
import { reviewedContentChanged } from '../shared/newsApproval';
import { sameApprovedOgrafReference } from '../shared/ografStory';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { approvedEditorialFieldsForTarget, canAttachApprovedOgraf, storedEditorialOgrafEvidence } from './graphicsStudioDraftsRouter';
import { moduleAllowed } from './moduleAccess';
import { SyncReject } from './syncStampers';
import { isArchivedOgraf } from './graphicsStudioDraftsRouter';
import { normalizeInstances, verifyInstances } from './ografInstances';

const editable = new Set(['DRAFT', 'IN_PROGRESS', 'NEEDS_REVISION']);
const reviewing = new Set(['UNDER_REVIEW', 'APPROVED', 'SCHEDULED', 'PUBLISHED']);
const invalid = 'راجع الحقول المطلوبة في قالب الجرافيك المعتمد للخبر.';
const unavailable = 'لا يتاح قالب الجرافيك المعتمد في نطاق هذا الخبر.';

export function checkNewsGraphics(db: NewsroomDatabase, auth: AuthContext, enabled: boolean,
  before: (NewsItem & { deletedAt?: string }) | undefined | null, after: NewsItem & { deletedAt?: string }) {
  if (after.deletedAt) {
    if (before?.ografInstances) after.ografInstances = before.ografInstances;
    else delete after.ografInstances;
    if (before?.approvedOgrafUsage != null) after.approvedOgrafUsage = before.approvedOgrafUsage;
    else delete after.approvedOgrafUsage;
    return;
  }
  if (!Object.hasOwn(after, 'approvedOgrafUsage') && before?.approvedOgrafUsage != null) {
    after.approvedOgrafUsage = before.approvedOgrafUsage;
  }
  const current = after.approvedOgrafUsage ?? null;
  const previous = before?.approvedOgrafUsage ?? null;
  // Bind new drafts before their first graphics edit, including offline drafts.
  // Historical records are bound only when the author explicitly chooses a
  // station together with the first template in an unassigned draft.
  if (enabled && !before && !after.stationId && after.status === 'DRAFT' && auth.user.stationId &&
      after.authorId === auth.user.id) after.stationId = auth.user.stationId;
  const instancesChanged = normalizeInstances(before, after);
  if (current === null && previous === null && !instancesChanged && !after.ografInstances?.length) return;
  const parsed = current === null ? null : boundStaticOgrafSchema.safeParse(current);
  if (parsed && !parsed.success) throw new SyncReject('INVALID', invalid);
  const { reference, ...form } = current ?? {};
  const { reference: previousReference, ...previousForm } = previous ?? {};
  const changed = instancesChanged || !sameApprovedOgrafReference(previousReference, reference) ||
    !sameOgrafEditorialUsage(previous && previousForm, current && form);
  const bindingDraft = before?.status === 'DRAFT' && after.status === 'DRAFT' && !before.stationId &&
    !before.deletedAt && !before.deskAssignment && !before.breakingRequest && !previous && !before.ografInstances?.length &&
    before.authorId === auth.user.id && before.authorId === after.authorId && after.stationId === auth.user.stationId;
  const moving = !!before && before.stationId !== after.stationId && !bindingDraft;
  const restoring = !!before?.deletedAt;
  const advancing = before?.status !== after.status && reviewing.has(after.status);
  if (!changed && !moving && !restoring && !advancing) return;
  if (!enabled) throw new SyncReject('FORBIDDEN', unavailable);
  if (moving) throw new SyncReject('FORBIDDEN', 'لا تغيّر محطة خبر مرتبط بالجرافيك؛ افصل القالب أولًا.');
  const firstSubmission = !before && after.status === 'UNDER_REVIEW' && !after.breakingRequest;
  if (changed && !firstSubmission && (!editable.has(after.status) || before && !editable.has(before.status))) {
    throw new SyncReject('INVALID', 'أعد الخبر إلى المسودة أو التصحيح قبل تعديل قالب الجرافيك.');
  }
  if (!parsed?.success && !after.ografInstances?.length) return;
  const stationId = before && !bindingDraft ? before.stationId : auth.user.stationId;
  if (!stationId || after.stationId && after.stationId !== stationId ||
      !moduleAllowed(auth, 'news', stationId) || auth.moduleScopeAllowed?.('news', stationId) === false) {
    throw new SyncReject('FORBIDDEN', unavailable);
  }
  const unchangedDecision = !changed && !restoring && before?.status === 'UNDER_REVIEW' &&
    after.status === 'APPROVED' && before.authorId === after.authorId && !reviewedContentChanged(before, after);
  verifyInstances(db, auth, { stationId }, before?.ografInstances, after.ografInstances, advancing,
    unchangedDecision ? 'news.approve' : undefined);
  after.stationId = stationId;
  if (!parsed?.success) return;
  const ref = parsed.data.reference;
  if (!sameApprovedOgrafReference(previousReference, ref) && isArchivedOgraf(db, ref)) throw new SyncReject('FORBIDDEN', unavailable);
  const canAttach = canAttachApprovedOgraf(db, auth, ref, { stationId });
  const stored = !canAttach && unchangedDecision
    ? storedEditorialOgrafEvidence(db, auth, ref, stationId, 'news.approve') : null;
  if (!canAttach && !stored) throw new SyncReject('FORBIDDEN', unavailable);
  const fields = canAttach ? approvedEditorialFieldsForTarget(db, auth, ref, { stationId }) : stored?.editorialFields;
  if (!fields || !ografEditorialValuesMatch({ mode: 'static', values: parsed.data.values }, fields, advancing)) throw new SyncReject('INVALID', invalid);
  after.approvedOgrafUsage = parsed.data;
}
