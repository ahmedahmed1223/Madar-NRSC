import { ApiError, apiFetch } from './http';
import { OFFLINE_WORK_LOG_SESSION_COOKIE } from '../shared/offlineWorkLogSession';
import { encryptOfflineValue, encryptWithKey, openEncryptedOfflineValue, decryptWithKey, type OfflineEncryptedValue } from './offlineAirStore';
import type { WorkLogDraftEntry } from '../shared/workLogBatch';
import type { OfflineWorkLogReferences, WorkLogConfig } from '../shared/workLogTemplates';

interface Profile {
  userId: string;
  stationId?: string | null;
  dbId: string;
  configuration: WorkLogConfig | null;
  offlineReferences?: OfflineWorkLogReferences;
  timeZone: string;
}

export interface OfflineAchievement extends WorkLogDraftEntry {
  id: string;
  workDate: string;
  ready: boolean;
  error?: string;
}

export type OfflineWorkLogProtection = { mode: 'device' } | { mode: 'passphrase'; secret: string };
type DeviceBinding = { session: string; owner: string };
type StoredProfile = OfflineEncryptedValue & { verifiedAt?: number; device?: DeviceBinding & { key: CryptoKey } };
type Vault = { profile: Profile; key: CryptoKey; salt: OfflineEncryptedValue['salt']; device?: DeviceBinding };
const PROFILE = 'profile';
const PREFIX = 'achievement:';
const DATABASE = 'madar-offline-work-log-v1';
const deviceSessionError = 'سجّل الدخول إلى حساب صاحب السجل أثناء الاتصال لفتح النسخة المحمية على هذا الجهاز.';

function deviceSession() {
  const name = OFFLINE_WORK_LOG_SESSION_COOKIE + '=';
  const marker = document.cookie.split(';').map(cookie => cookie.trim()).find(cookie => cookie.startsWith(name))?.slice(name.length);
  const expiry = marker?.match(/^[a-f0-9]{64}\.(\d+)$/)?.[1];
  return expiry && Number(expiry) > Date.now() ? marker : undefined;
}

async function deviceOwner(userId: string, salt: OfflineEncryptedValue['salt']) {
  const data = new TextEncoder().encode(salt.toString() + ':' + userId);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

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

const loadProfile = () => storage<StoredProfile | undefined>('readonly', store => store.get(PROFILE));

export async function offlineWorkLogProtection(userId?: string): Promise<{
  mode: 'device' | 'passphrase'; verifiedAt?: number; canOpenOffline: boolean; ownerMatches?: boolean;
} | null> {
  const record = await loadProfile();
  if (!record) return null;
  return record.device
    ? { mode: 'device' as const, verifiedAt: record.verifiedAt, canOpenOffline: record.device.session === deviceSession(),
      ownerMatches: !userId || record.device.owner === await deviceOwner(userId, record.salt) }
    : { mode: 'passphrase' as const, verifiedAt: record.verifiedAt, canOpenOffline: true };
}

async function verifiedProfile(userId: string, signal?: AbortSignal) {
  const timeout = () => signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);
  const me = await apiFetch<{ user?: { id: string; stationId?: string } | null; mustChangePassword?: boolean }>(
    '/api/v1/auth/me?optional=1', { cache: 'no-store', signal: timeout() },
  );
  if (me.user?.id !== userId || me.mustChangePassword) throw new Error('سجّل الدخول إلى حساب صاحب السجل للمزامنة.');
  const session = deviceSession();
  const { configuration, timeZone, dbId, userId: verifiedUserId, offlineReferences } = await apiFetch<{
    configuration: WorkLogConfig | null; timeZone: string; dbId: string; userId: string; offlineReferences?: OfflineWorkLogReferences;
  }>(
    '/api/v1/work-log?metadataOnly=1&offlineReferences=1', { cache: 'no-store', signal: timeout() },
  );
  if (verifiedUserId !== userId || deviceSession() !== session) throw new Error('سجّل الدخول إلى حساب صاحب السجل للمزامنة.');
  return { profile: { userId, dbId, stationId: me.user.stationId ?? null, configuration, timeZone, offlineReferences }, session };
}

export async function prepareOfflineWorkLog(protection: OfflineWorkLogProtection, userId: string, signal?: AbortSignal): Promise<Vault> {
  const { profile, session } = await verifiedProfile(userId, signal);
  let key: CryptoKey;
  let record: StoredProfile;
  if (protection.mode === 'device') {
    if (!session) throw new Error(deviceSessionError);
    key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const owner = await deviceOwner(userId, salt);
    record = { ...await encryptWithKey(profile, key, salt), device: { key, session, owner } };
  } else {
    ({ key, record } = await encryptOfflineValue(profile, protection.secret));
  }
  const vault = { profile, key, salt: record.salt, device: record.device };
  // Add the ciphertext and its device key atomically without replacing an existing vault.
  await storage('readwrite', store => {
    signal?.throwIfAborted();
    assertVaultSession(vault);
    return store.add({ ...record, verifiedAt: Date.now() }, PROFILE);
  });
  void navigator.storage?.persist?.().catch(() => {});
  return vault;
}

export async function unlockOfflineWorkLog(secret: string, currentUserId?: string, verifyOnline = false, signal?: AbortSignal): Promise<Vault> {
  const record = await loadProfile();
  if (!record) throw new Error('جهّز السجل أولًا أثناء الاتصال.');
  if (!record.device) {
    const { key, value } = await openEncryptedOfflineValue(record, secret);
    const profile = value as Profile;
    if (currentUserId && currentUserId !== profile.userId) throw new Error('النسخة على هذا الجهاز تخص حسابًا آخر.');
    return { profile, key, salt: record.salt };
  }

  const { key, session: savedSession, owner } = record.device;
  if (currentUserId && owner !== await deviceOwner(currentUserId, record.salt)) {
    throw new Error('النسخة على هذا الجهاز تخص حسابًا آخر.');
  }
  const verified = verifyOnline && currentUserId
    ? await verifiedProfile(currentUserId, signal).catch(error => {
      const unavailable = error instanceof TypeError || error instanceof ApiError && error.status >= 500 ||
        error instanceof DOMException && error.name === 'TimeoutError';
      if (deviceSession() === savedSession && unavailable) return undefined;
      throw error;
    })
    : undefined;
  const session = verified ? verified.session : deviceSession();
  if (!session || (!verified && session !== savedSession)) throw new Error(deviceSessionError);
  const profile = await decryptWithKey(record, key) as Profile;
  if (currentUserId && currentUserId !== profile.userId) throw new Error('النسخة على هذا الجهاز تخص حسابًا آخر.');
  const vault = { profile, key, salt: record.salt, device: { session, owner } };
  assertVaultSession(vault);
  if (!verified) return vault;
  assertSameWorkLog(profile, verified.profile);
  const keptProfile = profile.configuration?.departmentId !== verified.profile.configuration?.departmentId &&
    (await listOfflineAchievements(vault)).length ? profile : verified.profile;
  signal?.throwIfAborted();
  await updateVault(vault, PROFILE, keptProfile, savedSession);
  return { ...vault, profile: keptProfile };
}

export function hasVaultSession(vault: Vault) {
  return !vault.device || vault.device.session === deviceSession();
}

function assertVaultSession(vault: Vault) {
  if (!hasVaultSession(vault)) throw new Error(deviceSessionError);
}

export async function listOfflineAchievements(vault: Vault) {
  assertVaultSession(vault);
  const records = await storage<OfflineEncryptedValue[]>('readonly', store => store.getAll(IDBKeyRange.bound(PREFIX, PREFIX + '\uffff')));
  const drafts = await Promise.all(records.map(async record => await decryptWithKey(record, vault.key) as OfflineAchievement));
  assertVaultSession(vault);
  return drafts;
}

async function mutateVault(vault: Vault, mutate: (store: IDBObjectStore) => void, expectedSession = vault.device?.session) {
  assertVaultSession(vault);
  await storage('readwrite', store => {
    const current = store.get(PROFILE);
    current.onsuccess = () => {
      const profile = current.result as StoredProfile | undefined;
      if (!profile || profile.device?.session !== expectedSession || !hasVaultSession(vault)
        || !vault.salt.every((byte, index) => byte === profile.salt[index])) store.transaction.abort();
      else mutate(store);
    };
    return current;
  });
}

async function updateVault(vault: Vault, key: string, value: unknown, expectedSession = vault.device?.session) {
  const record: StoredProfile = await encryptWithKey(value, vault.key, vault.salt);
  if (key === PROFILE) record.verifiedAt = Date.now();
  if (key === PROFILE && vault.device) record.device = { ...vault.device, key: vault.key };
  await mutateVault(vault, store => store.put(record, key), expectedSession);
}

const workspaceKey = (key: string) => 'workspace:' + key;

export async function loadOfflineWorkspaceData<T>(vault: Vault, key: string): Promise<T | undefined> {
  assertVaultSession(vault);
  const record = await storage<OfflineEncryptedValue | undefined>('readonly', store => store.get(workspaceKey(key)));
  const value = record ? await decryptWithKey(record, vault.key) as T : undefined;
  assertVaultSession(vault);
  return value;
}

export function saveOfflineWorkspaceData(vault: Vault, key: string, value: unknown) {
  return updateVault(vault, workspaceKey(key), value);
}

/** Atomically reject concurrent changes from another tab instead of losing queued work. */
export async function changeOfflineWorkspaceData<T>(
  vault: Vault, key: string, change: (current: T | undefined) => T,
): Promise<T> {
  const id = workspaceKey(key);
  for (let attempt = 0; attempt < 5; attempt++) {
    assertVaultSession(vault);
    const prior = await storage<OfflineEncryptedValue | undefined>('readonly', store => store.get(id));
    const next = change(prior ? await decryptWithKey(prior, vault.key) as T : undefined);
    const record = await encryptWithKey(next, vault.key, vault.salt);
    let changed = false;
    await mutateVault(vault, store => {
      const request = store.get(id);
      request.onsuccess = () => {
        const current = request.result as OfflineEncryptedValue | undefined;
        const matches = current ? prior?.iv.every((byte, index) => byte === current.iv[index]) : !prior;
        if (!matches) { changed = true; return; }
        store.put(record, id);
      };
    });
    if (!changed) return next;
  }
  throw new Error('تغيّرت البيانات في نافذة أخرى. أعد المحاولة.');
}

export async function saveOfflineAchievement(vault: Vault, draft: OfflineAchievement) {
  await updateVault(vault, PREFIX + draft.id, draft);
}

export async function discardOfflineAchievement(vault: Vault, draft: OfflineAchievement) {
  assertVaultSession(vault);
  const key = PREFIX + draft.id;
  const snapshot = await storage<OfflineEncryptedValue | undefined>('readonly', store => store.get(key));
  if (!snapshot) return;
  const current = await decryptWithKey(snapshot, vault.key) as OfflineAchievement;
  if ((current.ready && !current.error) || JSON.stringify(current) !== JSON.stringify(draft)) {
    throw new Error('تغيّر الإنجاز على الجهاز. راجع القائمة قبل إعادة المحاولة.');
  }
  await mutateVault(vault, store => {
    const record = store.get(key);
    record.onsuccess = () => {
      const latest = record.result as OfflineEncryptedValue | undefined;
      if (!latest) return;
      if (!snapshot.iv.every((byte, index) => byte === latest.iv[index])) store.transaction.abort();
      else store.delete(key);
    };
  });
}

export async function removeEmptyWorkLogVault(vault: Vault) {
  const personalKey = workspaceKey('personal');
  const noteDraftKey = workspaceKey('note-draft');
  const records = await storage<OfflineEncryptedValue[]>('readonly', store =>
    store.getAll(IDBKeyRange.bound('workspace:', 'workspace:\uffff')));
  const personalRecord = await storage<OfflineEncryptedValue | undefined>('readonly', store => store.get(personalKey));
  const noteDraftRecord = await storage<OfflineEncryptedValue | undefined>('readonly', store => store.get(noteDraftKey));
  const personal = personalRecord ? await decryptWithKey(personalRecord, vault.key) as { pending?: Record<string, unknown> } : undefined;
  if (Object.keys(personal?.pending ?? {}).length || (noteDraftRecord && await decryptWithKey(noteDraftRecord, vault.key))) {
    throw new Error('زامن التغييرات الشخصية أو احفظ مسودة الملاحظة قبل حذف نسخة الجهاز.');
  }
  const known = new Set(records.map(row => row.iv.toString()));
  await mutateVault(vault, store => {
    const count = store.count(IDBKeyRange.bound(PREFIX, PREFIX + '\uffff'));
    count.onsuccess = () => {
      if (count.result || !hasVaultSession(vault)) { store.transaction.abort(); return; }
      const range = IDBKeyRange.bound('workspace:', 'workspace:\uffff');
      const workspace = store.getAll(range);
      workspace.onsuccess = () => {
        const latest = workspace.result as OfflineEncryptedValue[];
        const current = latest.map(row => row.iv.toString());
        if (current.length !== known.size || current.some(iv => !known.has(iv))) { store.transaction.abort(); return; }
        store.delete(range);
        store.delete(PROFILE);
      };
    };
  });
}

function assertSameWorkLog(saved: Profile, verified: Profile) {
  if (verified.dbId !== saved.dbId) throw new Error('تغيّرت قاعدة البيانات. احتفظ بالمسودات وراجع مدير النظام.');
}

function assertWorkLogDepartment(saved: Profile, verified: Profile) {
  if (!saved.configuration || verified.configuration?.departmentId !== saved.configuration.departmentId) {
    throw new Error('تغيّر القسم منذ تجهيز السجل. احتفظ بالمسودات وراجع مدير القسم.');
  }
}

export async function syncOfflineAchievements(vault: Vault) {
  assertVaultSession(vault);
  const { profile } = await verifiedProfile(vault.profile.userId);
  assertSameWorkLog(vault.profile, profile);
  assertWorkLogDepartment(vault.profile, profile);
  const departmentId = vault.profile.configuration!.departmentId;
  const drafts = await listOfflineAchievements(vault);
  // The server remains the authority on fields and permissions. Keep new templates for further local entries.
  await updateVault(vault, PROFILE, profile);
  let confirmed = 0;
  let pendingReview = 0;
  for (const draft of drafts) {
    if (!draft.ready || draft.error) continue;
    const { id, workDate, templateId, values, source } = draft;
    try {
      assertVaultSession(vault);
      const result = await apiFetch<{ batchId: string; pendingCount: number }>('/api/v1/work-log/entries', {
        method: 'POST', signal: AbortSignal.timeout(15_000),
        json: { workDate, entries: [{ templateId, values, source }], offline: {
          id, userId: vault.profile.userId, departmentId, dbId: vault.profile.dbId,
        } },
      });
      if (!result?.batchId) throw new Error('لم يصل تأكيد الحفظ من الخادم.');
      await mutateVault(vault, store => store.delete(PREFIX + id));
      confirmed++;
      pendingReview += result.pendingCount;
    } catch (error) {
      if (!(error instanceof ApiError) || (error.code !== 'work_log_reference_unavailable' && ![400, 404, 409, 422].includes(error.status))) throw error;
      await saveOfflineAchievement(vault, { ...draft, error: error.message });
    }
  }
  return { confirmed, pendingReview, profile };
}

export type OfflineWorkLogVault = Vault;
