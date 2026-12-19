import { nextApprovalStep, type Bulletin, type BulletinStory } from './bulletins';
export { ografVideoMime, ografVideoFilename } from '../../scripts/graphics-lab/media-format.mjs';
import { ografCueError, type StoryOgrafCue } from './ografStory';

export const ografMaxVideoBytes = 100 * 1024 * 1024;
export const ografMediaPathPattern = /^\/api\/v1\/media\/files\/[A-Za-z0-9_-]+$/;

export interface OgrafExportTicket {
  revision: number;
  cue: StoryOgrafCue;
  sizeBytes: number;
  mimeType: 'video/webm' | 'video/mp4';
  mediaPath: string;
  approvedAt: string;
  approvedByName?: string;
}

export function approvedOgrafExportError(story: BulletinStory, bulletin: Pick<Bulletin, 'approvalSteps'>, currentVersion: number, expectedVersion: number) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || currentVersion !== expectedVersion) {
    return 'تغيّرت نسخة القصة؛ أعد فتحها قبل تنزيل الحزمة';
  }
  if (story.status !== 'APPROVED' || story.deletedAt || story.killed || story.floated ||
      !story.approvedAt || !story.approvedById || nextApprovalStep(bulletin, story)) {
    return 'تنزيل الحزمة يتطلب نسخة محفوظة مكتملة الاعتماد وغير مستبعدة';
  }
  if (!story.ografCue || !story.clipMediaId) return 'أرفق فيديو من المكتبة وحدّد جرافيك القصة قبل تنزيل الحزمة';
  return ografCueError(story.ografCue, story.clipSeconds, true);
}

export async function readOgrafMediaBytes(response: Response, expectedBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.body || !Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > ografMaxVideoBytes) {
    throw new Error('حجم الفيديو غير مناسب للحزمة المحلية');
  }
  const bytes = new Uint8Array(expectedBytes);
  const reader = response.body.getReader();
  let read = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (read + value.byteLength > expectedBytes) throw new Error('تغيّر حجم فيديو الحزمة أثناء التنزيل');
      bytes.set(value, read);
      read += value.byteLength;
    }
  } finally {
    if (read !== expectedBytes) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (read !== expectedBytes) throw new Error('لم يكتمل تنزيل فيديو الحزمة');
  return bytes;
}
