import { beforeEach, expect, it, vi } from 'vitest';
import { saveConfirmedBulletinFormat } from '../../src/services/bulletinFormatSave';

const store = vi.hoisted(() => ({
  hasPendingWrite: vi.fn(),
  confirmedRow: vi.fn(),
  awaitWrite: vi.fn(),
}));
const write = vi.hoisted(() => vi.fn());
vi.mock('../../src/services/dataStore', () => ({ dataStore: store }));
vi.mock('../../src/services/api', () => ({ apiService: { saveBulletinFormat: write } }));
const draft = { id: 'fmt-a', name: 'الظهيرة' };
beforeEach(() => {
  vi.resetAllMocks();
  write.mockReturnValue(draft);
});

it('only accepts a save with a new server revision for the template', async () => {
  store.awaitWrite.mockResolvedValue({ ok: true });
  await expect(saveConfirmedBulletinFormat(draft)).rejects.toThrow('لم يؤكد الخادم');
  store.confirmedRow.mockReturnValueOnce(null).mockReturnValueOnce({ v: 1, d: draft });
  await expect(saveConfirmedBulletinFormat(draft)).resolves.toBeUndefined();
  expect(store.awaitWrite).toHaveBeenCalledWith('bulletinFormats', draft.id);
});

it('keeps device-only and server-rejected writes distinct from a receipt', async () => {
  store.awaitWrite.mockResolvedValueOnce({ ok: false, queued: true })
    .mockResolvedValueOnce({ ok: false, message: 'رفض الحفظ' });
  await expect(saveConfirmedBulletinFormat(draft)).rejects.toThrow('جهازك');
  await expect(saveConfirmedBulletinFormat(draft)).rejects.toThrow('رفض الحفظ');
});

it('prevents resubmission while pending and overwriting a newer revision', async () => {
  store.hasPendingWrite.mockReturnValueOnce(true);
  await expect(saveConfirmedBulletinFormat(draft)).rejects.toThrow('الحفظ السابق');
  store.confirmedRow.mockReturnValueOnce({ v: 3, d: { ...draft, name: 'تعديل آخر' } });
  await expect(saveConfirmedBulletinFormat(draft, 2)).rejects.toThrow('تغيّرت نسخة');
  expect(write).not.toHaveBeenCalled();
});

it('uses a late receipt for an unchanged retry instead of creating another template', async () => {
  store.confirmedRow.mockReturnValueOnce({ v: 1, d: { ...draft, updatedAt: '2026-12-14' } });
  await expect(saveConfirmedBulletinFormat(draft)).resolves.toBeUndefined();
  expect(write).not.toHaveBeenCalled();
});
