import type { BulletinFormat } from '../shared/bulletins';
import { apiService } from './api';
import { dataStore } from './dataStore';

/** Both template entry points keep a stable id while a save can still be retried. */
export async function saveConfirmedBulletinFormat(
  data: Partial<BulletinFormat> & { id: string },
  openedVersion = 0,
) {
  const collection = 'bulletinFormats';
  if (dataStore.hasPendingWrite(collection, data.id)) {
    throw new Error('الحفظ السابق بانتظار تأكيد الخادم. احتفظ بالتعديلات حتى ينتهي.');
  }
  const previous = dataStore.confirmedRow(collection, data.id);
  // A timed-out or offline submission may have been accepted since the form was opened.
  // An unchanged retry can use that receipt without sending another write.
  if (previous?.d && !previous.d.deletedAt && previous.v > openedVersion &&
    Object.entries(data).every(([key, value]) =>
      key === 'updatedAt' || key === 'editorName' || JSON.stringify(previous.d[key]) === JSON.stringify(value))) {
    return;
  }
  if ((previous?.v ?? 0) !== openedVersion || previous?.d?.deletedAt) {
    throw new Error('تغيّرت نسخة القالب. راجع القالب المحفوظ قبل إعادة التعديل.');
  }
  const saved = apiService.saveBulletinFormat(data);
  const outcome = await dataStore.awaitWrite(collection, saved.id);
  if (!outcome.ok) {
    throw new Error(outcome.queued
      ? 'حُفظ على جهازك فقط وسيُرسَل عند عودة الاتصال.'
      : outcome.message || 'لم يؤكد الخادم حفظ القالب.');
  }
  // awaitWrite also resolves if the local store did not enqueue a write.
  const confirmed = dataStore.confirmedRow(collection, saved.id);
  if (!confirmed || confirmed.v <= openedVersion || confirmed.d?.id !== saved.id || confirmed.d.deletedAt) {
    throw new Error('لم يؤكد الخادم حفظ القالب.');
  }
}
