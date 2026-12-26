import type { BulletinStory } from '../shared/bulletins';
import { storyTypeOf } from '../shared/bulletins';
import { bulletinClipUploadId } from '../shared/bulletinMediaReview';
import { ografEditorialUsageSchema, ografEditorialValuesMatch } from '../shared/ografEditorialFields';
import { ografRevisionChanged, sameApprovedOgrafReference } from '../shared/ografStory';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { approvedEditorialFieldsForTarget, canAttachApprovedOgraf, storedEditorialOgrafEvidence } from './graphicsStudioDraftsRouter';
import { canRead } from './policy';
import { SyncReject } from './syncStampers';
import { normalizeInstances, verifyInstances } from './ografInstances';
import { anchorIssue, scriptCues } from '../shared/ografScript';

type Target = { id: string; deletedAt?: unknown; stationId?: unknown; ownerStationId?: unknown; status?: unknown };
const invalid = 'راجع قالب الجرافيك وحقوله وتوقيته قبل حفظ القصة.';

export function checkBulletinOgrafUsage(db: NewsroomDatabase, auth: AuthContext, enabled: boolean,
  bulletin: Target | undefined, before: BulletinStory | undefined, after: BulletinStory) {
  if (!Object.hasOwn(after, 'approvedOgrafUsage') && before?.approvedOgrafUsage != null) {
    after.approvedOgrafUsage = sameApprovedOgrafReference(before.approvedOgraf, after.approvedOgraf)
      ? before.approvedOgrafUsage : null;
  }
  const parsed = after.approvedOgrafUsage == null ? null : ografEditorialUsageSchema.safeParse(after.approvedOgrafUsage);
  if (parsed && (!parsed.success || !after.approvedOgraf)) throw new SyncReject('INVALID', invalid);
  if (parsed?.success) after.approvedOgrafUsage = parsed.data;

  normalizeInstances(before, after, after.clipSeconds || after.manualSeconds, after.approvedOgrafUsage);
  if (after.status === 'APPROVED' && after.ografInstances?.some(item => item.scriptAnchor)) {
    const issue = anchorIssue(after.ografInstances, scriptCues(after.script ?? ''));
    if (issue) throw new SyncReject('INVALID', issue);
  }
  const changing = !before || ografRevisionChanged(before, after);
  const moving = before?.bulletinId !== after.bulletinId || Boolean(before?.killed || before?.deletedAt);
  const deciding = after.status !== before?.status || after.status === 'APPROVED' && Boolean(before?.approvals?.length);
  // A stale compatible client cannot change a frozen graphic by omitting these values.
  if (!changing && !moving && !deciding) return;
  if (!after.approvedOgraf && before?.approvedOgrafUsage == null &&
      !after.ografInstances?.length && !before?.ografInstances?.length) return;
  if (!enabled || !bulletin || bulletin.deletedAt || bulletin.status !== 'PLANNING' ||
      db.getRow('onAir', bulletin.id)?.d.status === 'LIVE') throw new SyncReject('FORBIDDEN', invalid);
  // A single submit cannot create/change this usage and simultaneously sign it off.
  if (changing && after.status === 'APPROVED' && before?.status !== 'APPROVED') {
    throw new SyncReject('INVALID', 'احفظ تعديل الجرافيك أولًا ثم اعتمد النسخة المحفوظة.');
  }
  verifyInstances(db, auth, bulletin, before?.bulletinId === after.bulletinId ? before.ografInstances : undefined,
    after.ografInstances, after.status !== 'DRAFT', !changing && !moving
      ? (auth.can('bulletins.edit') ? 'bulletins.edit' : 'bulletins.approve') : undefined);
  if (!after.approvedOgraf) return;
  const station = bulletin.stationId ?? bulletin.ownerStationId;
  const allowed = canAttachApprovedOgraf(db, auth, after.approvedOgraf, bulletin);
  // A desk reviewer may validate the exact unchanged revision without gaining
  // access to the graphics library. Missing evidence is not a fieldless template.
  const stored = !allowed && !changing && !moving && typeof station === 'string' &&
    (bulletin.ownerStationId == null || bulletin.ownerStationId === station)
    ? storedEditorialOgrafEvidence(db, auth, after.approvedOgraf, station,
      auth.can('bulletins.edit') ? 'bulletins.edit' : 'bulletins.approve') : null;
  if (!allowed && !stored) throw new SyncReject('FORBIDDEN', invalid);
  const fields = allowed ? approvedEditorialFieldsForTarget(db, auth, after.approvedOgraf, bulletin) : stored?.editorialFields;
  if (!parsed?.success) {
    if (after.status !== 'DRAFT' && fields?.some(field => field.required)) {
      throw new SyncReject('INVALID', 'أكمل حقول قالب الجرافيك المطلوبة قبل إرسال القصة للمراجعة أو اعتمادها.');
    }
    return;
  }
  if (!fields || !ografEditorialValuesMatch(parsed.data, fields, after.status !== 'DRAFT')) throw new SyncReject('INVALID', invalid);
  if (parsed.data.mode === 'timed') {
    const media = after.clipMediaId ? db.getRow('media', after.clipMediaId)?.d : undefined;
    const uploadId = bulletinClipUploadId(media);
    const duration = media?.durationSeconds;
    const upload = uploadId && db.getUpload(uploadId);
    if (!storyTypeOf(after.type).clip || after.clipUrl || !media || media.deletedAt || media.privateMessageMedia ||
        media.mediaType !== 'VIDEO' || !canRead(auth, 'media', media, (collection, id) => db.getRow(collection, id)?.d) ||
        uploadId !== parsed.data.uploadId || !upload || upload.scope !== 'media' || !upload.mimeType.startsWith('video/') ||
        upload.sizeBytes <= 0 || typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 ||
        parsed.data.outMs > Math.floor(duration * 1000) ||
        (typeof after.clipSeconds === 'number' && Number.isFinite(after.clipSeconds) &&
          parsed.data.outMs > Math.floor(after.clipSeconds * 1000))) throw new SyncReject('INVALID', invalid);
  }
}
