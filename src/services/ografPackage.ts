import { apiFetch, streamApiResponse } from './http';
import { ografMaxVideoBytes, ografMediaPathPattern, ografVideoFilename, ografVideoMime, readOgrafMediaBytes, type OgrafExportTicket } from '../shared/ografExport';

export async function buildOgrafArchive(ticket: OgrafExportTicket, video: Uint8Array<ArrayBuffer>) {
  const mime = ografVideoMime(ticket.mimeType);
  if (!mime || video.byteLength !== ticket.sizeBytes || !video.byteLength || video.byteLength > ografMaxVideoBytes ||
      !ografMediaPathPattern.test(ticket.mediaPath) || !Number.isSafeInteger(ticket.revision) || ticket.revision < 1) {
    throw new Error('ملف الحزمة لا يطابق النسخة المعتمدة');
  }
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', video));
  const sha256 = Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
  const { templateId, inMs, outMs, title, subtitle } = ticket.cue;
  const { default: JSZip } = await import('jszip');
  const archive = new JSZip();
  archive.file('package.json', JSON.stringify({
    schemaVersion: 1, revision: ticket.revision, templateId,
    video: { bytes: video.byteLength, sha256, ...(mime === 'video/mp4' ? { mimeType: mime } : {}) }, cues: [{ inMs, outMs, title, subtitle }],
  }, null, 2));
  archive.file('approval.json', JSON.stringify({
    approvedAt: ticket.approvedAt, approvedByName: ticket.approvedByName,
    purpose: 'LOCAL_PREVIEW_ONLY',
  }, null, 2));
  archive.file(ografVideoFilename(mime), video);
  return archive.generateAsync({ type: 'blob', compression: 'STORE' });
}

export async function downloadApprovedOgrafPackage({ bulletinId, storyId, expectedVersion }: {
  bulletinId: string; storyId: string; expectedVersion: number;
}) {
  const path = '/api/v1/bulletins/' + encodeURIComponent(bulletinId) + '/stories/' + encodeURIComponent(storyId) +
    '/ograf-export?version=' + encodeURIComponent(expectedVersion);
  const load = () => apiFetch<{ data: OgrafExportTicket }>(path, { cache: 'no-store', redirect: 'error' });
  const { data: ticket } = await load();
  if (!ografVideoMime(ticket.mimeType) || !ografMediaPathPattern.test(ticket.mediaPath) || ticket.revision !== expectedVersion ||
      !Number.isSafeInteger(ticket.sizeBytes) || ticket.sizeBytes < 1 || ticket.sizeBytes > ografMaxVideoBytes) {
    throw new Error('فيديو الحزمة أو نسختها غير متاح');
  }
  const response = await streamApiResponse(ticket.mediaPath + '?download=1', { cache: 'no-store', redirect: 'error' });
  if (ografVideoMime(response.headers.get('Content-Type')) !== ticket.mimeType) {
    await response.body?.cancel().catch(() => {});
    throw new Error('نوع الفيديو الذي وصل لا يطابق ملف المكتبة المعتمد');
  }
  const archive = await buildOgrafArchive(ticket, await readOgrafMediaBytes(response, ticket.sizeBytes));
  // Check the same version and clip again after fetching bytes and building the archive.
  const { data: confirmed } = await load();
  if (JSON.stringify(confirmed) !== JSON.stringify(ticket)) throw new Error('تغيّرت القصة أو مادتها؛ أعد فتحها قبل تنزيل حزمة جديدة');
  const url = URL.createObjectURL(archive);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'madar-ograf-' + storyId.replace(/[^A-Za-z0-9_-]/g, '-') + '-v' + expectedVersion + '.zip';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
