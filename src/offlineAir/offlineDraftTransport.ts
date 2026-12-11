import { isLockActive, type EntityRow } from '../shared/collections';
import type { SyncScope } from '../services/dataSyncOutbox';

export type OfflineDraftCollection = 'episodes' | 'bulletinStories';
export type RemoteDraftRow = {
  c: OfflineDraftCollection;
  id: string;
  v: number;
  d: { script?: string; rundown?: { id: string; scriptText?: string; script?: string }[]; brief?: unknown };
};

export class OfflineDraftHttpError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function request(url: string, body?: unknown) {
  const response = await fetch(url, {
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
    ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NRCS-Client': 'web' }, body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new OfflineDraftHttpError(result.error || 'تعذر الاتصال بالخادم', response.status);
  return result;
}

export async function readOfflineDraftTarget(scope: SyncScope, collection: OfflineDraftCollection, id: string): Promise<RemoteDraftRow> {
  const params = new URLSearchParams({ userId: scope.userId, dbId: scope.dbId });
  const result = await request('/api/v1/air-offline/draft-target/' + collection + '/' + encodeURIComponent(id) + '?' + params);
  const row = result.row;
  if (result.dbId !== scope.dbId || result.userId !== scope.userId) throw new Error('تغير المستخدم أو قاعدة البيانات');
  if (!row || row.c !== collection || row.id !== id || !Number.isSafeInteger(row.v) || !row.d) {
    throw new Error('تعذر التحقق من نسخة الخادم');
  }
  return row;
}

export async function acquireOfflineDraftLease(
  syncScope: SyncScope, collection: OfflineDraftCollection, id: string, assertCurrent?: () => Promise<void>,
): Promise<EntityRow> {
  const { userId, dbId } = syncScope;
  const episode = collection === 'episodes';
  await assertCurrent?.();
  const lockId = collection + ':' + id;
  const me = await request('/api/v1/auth/me');
  if (me.user?.id !== userId) throw new Error('تغير المستخدم أثناء المقارنة؛ لم تطبق المسودة');
  await assertCurrent?.();
  const bootstrap = await request('/api/v1/data');
  await assertCurrent?.();
  if (bootstrap.dbId !== dbId) throw new Error('تغيرت قاعدة البيانات');
  const existing: EntityRow | undefined = bootstrap.collections.editLocks.find((row: EntityRow) => row.id === lockId);
  if (episode && isLockActive(existing?.d)) {
    throw new Error('الحلقة مفتوحة للتحرير في نافذة أو لدى زميل. أغلق التحرير هناك ثم أعد المقارنة.');
  }
  if (!episode && existing?.d.userId !== userId && Date.parse(existing?.d.expiresAt || '') > Date.now()) {
    throw new Error('المادة قيد التحرير لدى زميل؛ لم يتم الاستيلاء على قفله');
  }
  const locks = await request('/api/v1/data/sync', { syncScope, ops: [{
    c: 'editLocks', op: 'upsert', id: lockId,
    ...(episode ? { baseV: existing?.v ?? 0 } : existing ? { baseV: existing.v } : {}),
    d: { id: lockId, collection, entityId: id, heartbeat: Date.now() },
  }] });
  const acquired = locks.results?.[0];
  if (!acquired?.ok) throw new Error(acquired?.message || 'تعذر الحصول على قفل التحرير');
  const row = acquired.row;
  if (locks.dbId !== dbId || !row || row.id !== lockId || row.d?.userId !== userId || !Number.isSafeInteger(row.v)) {
    throw new Error('لم يؤكد الخادم قفل التحرير');
  }
  return row;
}

export async function releaseOfflineDraftLease(syncScope: SyncScope, lease: EntityRow): Promise<void> {
  const release = await request('/api/v1/data/sync', { syncScope, ops: [{ c: 'editLocks', op: 'delete', id: lease.id, baseV: lease.v }] });
  if (!release.results?.[0]?.ok) throw new Error('لم يُؤكد رفع القفل. راجع حالة التحرير قبل المحاولة مجددًا.');
}

export async function submitOfflineDraft(scope: SyncScope, draft: object): Promise<void> {
  const result = await request('/api/v1/air-offline/apply-draft', { ...draft, ...scope });
  if (result?.success !== true || result.result?.ok !== true) throw new Error('تعذر تأكيد نتيجة التطبيق');
}
