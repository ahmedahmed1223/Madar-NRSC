import { ApiError, apiFetch } from './http';
import { encryptOfflineValue, encryptWithKey, openEncryptedOfflineValue, decryptWithKey, type OfflineEncryptedValue } from './offlineAirStore';
import type { WorkLogDraftEntry } from '../shared/workLogBatch';
import type { WorkLogConfig } from '../shared/workLogTemplates';

interface Profile {
  userId: string;
  dbId: string;
  configuration: WorkLogConfig;
  timeZone: string;
}

export interface OfflineAchievement extends WorkLogDraftEntry {
  id: string;
  workDate: string;
  ready: boolean;
  error?: string;
}

type Vault = { profile: Profile; key: CryptoKey; salt: OfflineEncryptedValue['salt'] };
const PROFILE = 'profile';
const PREFIX = 'achievement:';
const DATABASE = 'madar-offline-work-log-v1';

async function storage<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('encrypted');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('أغلق نوافذ سجل العمل الأخرى ثم أعد المحاولة.'));
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction('encrypted', mode);
      const request = run(transaction.objectStore('encrypted'));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error('تعذّر حفظ البيانات على الجهاز.'));
    });
  } finally { db.close(); }
}

const loadProfile = () => storage<OfflineEncryptedValue | undefined>('readonly', store => store.get(PROFILE));

export async function hasOfflineWorkLog() {
  return !!await loadProfile();
}

async function verifiedProfile(userId: string): Promise<Profile> {
  const me = await apiFetch<{ user?: { id: string } | null; mustChangePassword?: boolean }>(
    '/api/v1/auth/me?optional=1', { cache: 'no-store', signal: AbortSignal.timeout(10_000) },
  );
  if (me.user?.id !== userId || me.mustChangePassword) throw new Error('سجّل الدخول إلى حساب صاحب السجل للمزامنة.');
  const { configuration, timeZone, dbId } = await apiFetch<{ configuration: WorkLogConfig | null; timeZone: string; dbId: string }>(
    '/api/v1/work-log?metadataOnly=1', { cache: 'no-store', signal: AbortSignal.timeout(10_000) },
  );
  if (!configuration?.templates.length) throw new Error('لا توجد نماذج سجل عمل متاحة لحسابك.');
  return { userId, dbId, configuration, timeZone };
}

export async function prepareOfflineWorkLog(secret: string, userId: string): Promise<Vault> {
  const profile = await verifiedProfile(userId);
  const { key, record } = await encryptOfflineValue(profile, secret);
  // An existing vault can contain unsent work. Preparing again must never replace its key.
  await storage('readwrite', store => store.add(record, PROFILE));
  void navigator.storage?.persist?.().catch(() => {});
  return { profile, key, salt: record.salt };
}

export async function unlockOfflineWorkLog(secret: string, currentUserId?: string): Promise<Vault> {
  const record = await loadProfile();
  if (!record) throw new Error('جهّز السجل أولًا أثناء الاتصال.');
  const { key, value } = await openEncryptedOfflineValue(record, secret);
  const profile = value as Profile;
  if (currentUserId && currentUserId !== profile.userId) throw new Error('النسخة على هذا الجهاز تخص حسابًا آخر.');
  return { profile, key, salt: record.salt };
}

export async function listOfflineAchievements(vault: Vault) {
  const records = await storage<OfflineEncryptedValue[]>('readonly', store => store.getAll(IDBKeyRange.bound(PREFIX, PREFIX + '\uffff')));
  return Promise.all(records.map(async record => await decryptWithKey(record, vault.key) as OfflineAchievement));
}

async function updateVault(vault: Vault, key: string, value: unknown) {
  const record = await encryptWithKey(value, vault.key, vault.salt);
  await storage('readwrite', store => {
    const current = store.get(PROFILE);
    current.onsuccess = () => {
      const profile = current.result as OfflineEncryptedValue | undefined;
      if (!profile || !vault.salt.every((byte, index) => byte === profile.salt[index])) store.transaction.abort();
      else store.put(record, key);
    };
    return current;
  });
}

export async function saveOfflineAchievement(vault: Vault, draft: OfflineAchievement) {
  await updateVault(vault, PREFIX + draft.id, draft);
}

export async function removeOfflineAchievement(id: string) {
  await storage('readwrite', store => store.delete(PREFIX + id));
}

export async function removeEmptyWorkLogVault() {
  await storage('readwrite', store => {
    const count = store.count(IDBKeyRange.bound(PREFIX, PREFIX + '\uffff'));
    count.onsuccess = () => {
      if (count.result) store.transaction.abort();
      else store.delete(PROFILE);
    };
    return count;
  });
}

export async function syncOfflineAchievements(vault: Vault) {
  const profile = await verifiedProfile(vault.profile.userId);
  if (profile.dbId !== vault.profile.dbId) throw new Error('تغيّرت قاعدة البيانات. احتفظ بالمسودات وراجع مدير النظام.');
  const drafts = await listOfflineAchievements(vault);
  if (profile.configuration.departmentId !== vault.profile.configuration.departmentId) {
    throw new Error('تغيّر القسم منذ تجهيز السجل. احتفظ بالمسودات وراجع مدير القسم.');
  }
  // The server remains the authority on fields and permissions. Keep new templates for further local entries.
  await updateVault(vault, PROFILE, profile);
  let confirmed = 0;
  let pendingReview = 0;
  for (const draft of drafts) {
    if (!draft.ready || draft.error) continue;
    const { id, workDate, templateId, values, source } = draft;
    try {
      const result = await apiFetch<{ batchId: string; pendingCount: number }>('/api/v1/work-log/entries', {
        method: 'POST', signal: AbortSignal.timeout(15_000),
        json: { workDate, entries: [{ templateId, values, source }], offline: {
          id, userId: vault.profile.userId, departmentId: vault.profile.configuration.departmentId, dbId: vault.profile.dbId,
        } },
      });
      if (!result?.batchId) throw new Error('لم يصل تأكيد الحفظ من الخادم.');
      await removeOfflineAchievement(id);
      confirmed++;
      pendingReview += result.pendingCount;
    } catch (error) {
      if (!(error instanceof ApiError) || ![400, 404, 409, 422].includes(error.status)) throw error;
      await saveOfflineAchievement(vault, { ...draft, error: error.message });
    }
  }
  return { confirmed, pendingReview, profile };
}

export type OfflineWorkLogVault = Vault;
