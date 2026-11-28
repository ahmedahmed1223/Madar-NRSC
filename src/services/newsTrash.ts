import type { SyncOp, SyncOpResult } from '../shared/collections';
import { authClient, type SessionInfo } from './authClient';
import { dataStore } from './dataStore';
import { ApiError, apiFetch } from './http';

const unconfirmedMove = 'لم يؤكد الخادم نقل الخبر. تحقّق من سلة المحذوفات قبل إعادة المحاولة.';
const pendingMoves = new Set<{ session: SessionInfo; newsId: string; controller: AbortController }>();

export function interruptNewsTrashMoves(session: SessionInfo): boolean {
  let interrupted = false;
  for (const move of pendingMoves) {
    if (move.session !== session) continue;
    move.controller.abort();
    interrupted = true;
  }
  return interrupted;
}

/** A confirmed trash click sends one versioned write and never enters the offline edit queue. */
export async function moveNewsToTrash(newsId: string, userId: string): Promise<void> {
  const session = authClient.getSession();
  if (!session || session.user.id !== userId) throw new Error('سجّل الدخول ثم أعد تأكيد نقل الخبر إلى السلة.');
  if (navigator.onLine === false) throw new Error('اتصل بالشبكة ثم أعد تأكيد نقل الخبر إلى السلة.');
  for (const move of pendingMoves) {
    if (move.session === session && move.newsId === newsId) throw new Error('جارٍ التحقق من طلب نقل هذا الخبر إلى السلة.');
  }

  const base = dataStore.confirmedRow('news', newsId);
  if (!base) throw new Error('انتظر اكتمال مزامنة الخبر قبل نقله إلى السلة.');
  if (base.d.deletedAt) return;
  const op: SyncOp = {
    c: 'news', op: 'upsert', id: newsId, baseV: base.v, p: base.p,
    d: { ...base.d, deletedAt: new Date().toISOString(), isBreaking: false },
  };

  const move = { session, newsId, controller: new AbortController() };
  pendingMoves.add(move);
  try {
    const signal = AbortSignal.any([move.controller.signal, AbortSignal.timeout(15_000)]);
    let response: { results: SyncOpResult[] };
    try {
      response = await apiFetch('/api/v1/data/sync', { method: 'POST', json: { ops: [op] }, signal });
    } catch (error) {
      if (error instanceof ApiError && [400, 401, 403, 409, 413, 422].includes(error.status)) throw error;
      throw new Error(unconfirmedMove);
    }
    const result = response?.results?.[0];
    if (result?.ok === false) throw new Error(result.message);
    if (!result || result.row.c !== 'news' || result.row.id !== newsId || !result.row.d?.deletedAt) throw new Error(unconfirmedMove);
    if (authClient.getSession() !== session) throw new Error(unconfirmedMove);
    void dataStore.pull();
  } finally {
    pendingMoves.delete(move);
  }
}
