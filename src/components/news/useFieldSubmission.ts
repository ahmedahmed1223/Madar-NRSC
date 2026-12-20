import { workspaceSessionStorage } from '../../services/sharedTerminal';
import { useLayoutEffect, useRef, useState } from 'react';
import { dataStore, type WriteOutcome } from '../../services/dataStore';
import { fieldDeskMessage, matchesFieldReceipt, sendFieldBreaking, sendFieldUpdate, type FieldBreakingInput } from '../../services/newsReview';
import { notify } from '../../services/notify';
import { newId } from '../../shared/ids';

interface FieldDraft {
  draftKey: string;
  draftSnapshot: string;
  persistDraft: () => boolean;
  onConfirmed: (snapshot: string) => boolean;
  hasFullOnlyChanges: boolean;
}

type Attempt = { id: string; snapshot?: string; updateOf?: string };

// A scoped row ID is enough to follow a pending write after reload. The sync store owns the data.
function trackSend(key: string, id?: string) {
  try {
    if (id) workspaceSessionStorage().setItem(key, id);
    else workspaceSessionStorage().removeItem(key);
  } catch { /* The live form still works with storage disabled. */ }
}

export function useFieldSubmission(userId: string, input: FieldBreakingInput, draft: FieldDraft) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState('');
  const [savedId, setSavedId] = useState('');
  const [updateOf, setUpdateOf] = useState('');
  const key = 'madar-field-receipt:' + draft.draftKey;
  const activeKey = useRef('');
  const attempt = useRef<Attempt | undefined>(undefined);
  // A timeout can hide a committed transaction. Reuse the story ID even if the
  // browser reopens before a sync receipt is available.
  const retryId = useRef('');
  const confirmed = savedId && dataStore.confirmedRow('news', savedId)?.d;
  const alreadySent = Boolean(confirmed && matchesFieldReceipt(confirmed, input, userId));

  const settle = (id: string, result: WriteOutcome) => {
    const sent = attempt.current;
    if (activeKey.current !== key || sent?.id !== id) return;
    if (!result.ok && result.pending) {
      setPending(result.queued ? 'الإرسال في انتظار الاتصال. ستُزامَن النسخة المرسلة تلقائيًا.' :
        result.message || 'بانتظار تأكيد الحفظ من الخادم.');
      return;
    }
    attempt.current = undefined;
    setPending('');
    if (sent.updateOf) {
      if (!result.ok) {
        setError(result.message || 'لم يؤكد الخادم حفظ التحديث. بقي النص في المسودة.');
        return;
      }
      notify({ type: 'success', title: 'حُفظ التحديث الميداني', message: 'أضيف التحديث إلى سجل الخبر دون تغيير نص المحرر.' });
      trackSend(key + ':update');
      if (sent.snapshot && draft.onConfirmed(sent.snapshot)) {
        trackSend(key);
        trackSend(key + ':target');
      }
      else setSavedId(sent.updateOf);
      return;
    }
    const serverCopy = dataStore.confirmedRow('news', id)?.d;
    if (!result.ok && serverCopy?.authorId !== userId) {
      setError(result.message || 'رفض الخادم الإرسال. بقي النص في النموذج.');
      return;
    }
    if (!result.ok) {
      // A conflict may be a replay of our own write. Never discard edits on
      // conflict, even if this ID is now visible on the server.
      setSavedId(id);
      setError('توجد نسخة محفوظة لهذا البلاغ. راجعها قبل إرسال خبر جديد.');
      return;
    }
    notify({ type: 'success', title: 'حُفظ الخبر', message: fieldDeskMessage(id) });
    // Never clear a recovered draft or the full editor's unpublished fields.
    if (sent.snapshot && draft.onConfirmed(sent.snapshot)) trackSend(key);
    else setSavedId(id);
  };

  useLayoutEffect(() => {
    activeKey.current = key;
    let id: string | null = null;
    try { id = workspaceSessionStorage().getItem(key); } catch { /* No storage. */ }
    retryId.current = id ?? '';
    setSavedId('');
    let target = '';
    try { target = workspaceSessionStorage().getItem(key + ':target') || ''; } catch { /* No storage. */ }
    setUpdateOf(target);
    setPending('');
    setError(null);
    let update = '';
    try { update = workspaceSessionStorage().getItem(key + ':update') || ''; } catch { /* No storage. */ }
    if (id && update) {
      setUpdateOf(id);
      if (dataStore.hasPendingWrite('comments', update)) {
        attempt.current = { id: update, updateOf: id };
        setPending('بانتظار تأكيد التحديث من الخادم.');
      } else if (dataStore.confirmedRow('comments', update)?.d?.authorId === userId) {
        setSavedId(id);
        setError('حُفظ التحديث السابق. راجع المسودة المستعادة قبل إرسال تحديث آخر.');
      }
    } else if (id && dataStore.hasPendingWrite('news', id)) {
      attempt.current = { id };
      setPending('بانتظار تأكيد الحفظ من الخادم.');
    } else if (id && dataStore.confirmedRow('news', id)?.d?.authorId === userId) {
      setSavedId(id);
    }
    return () => { activeKey.current = ''; attempt.current = undefined; };
  }, [key, userId]);

  useLayoutEffect(() => dataStore.subscribe(event => {
    // The sync store emits confirmation before replacing the local row with the server receipt.
    if (event.type === 'write-confirmation' && event.collection === (attempt.current?.updateOf ? 'comments' : 'news') && event.id === attempt.current?.id) {
      queueMicrotask(() => settle(event.id, event.outcome));
    }
  }));

  const send = async (target = '') => {
    if (activeKey.current !== key || attempt.current || (!target && alreadySent)) return;
    draft.persistDraft();
    if (target) {
      const id = newId('cmt');
      sendFieldUpdate(target, input, id);
      trackSend(key, target);
      trackSend(key + ':update', id);
      setSavedId(target);
      attempt.current = { id, updateOf: target, snapshot: draft.hasFullOnlyChanges ? undefined : draft.draftSnapshot };
      settle(id, await dataStore.awaitWrite('comments', id));
      return;
    }
    const id = savedId || !retryId.current ? newId('nws') : retryId.current;
    if (dataStore.hasPendingWrite('news', id)) {
      attempt.current = { id };
      setPending('بانتظار تأكيد الحفظ من الخادم.');
      return;
    }
    if (dataStore.confirmedRow('news', id)?.d?.authorId === userId) {
      setSavedId(id);
      return;
    }
    const item = sendFieldBreaking({ ...input, id });
    trackSend(key + ':update');
    retryId.current = item.id;
    attempt.current = { id: item.id, snapshot: draft.hasFullOnlyChanges ? undefined : draft.draftSnapshot };
    trackSend(key, item.id);
    setSavedId('');
    settle(item.id, await dataStore.awaitWrite('news', item.id));
  };

  return { error, setError, savedId, pending, alreadySent, send, updateOf,
    setUpdateOf: (id: string) => {
      if (attempt.current) return;
      trackSend(key + ':target', id);
      trackSend(key + ':update');
      setUpdateOf(id);
      setError(null);
    },
    forget: () => { if (!pending) { trackSend(key); trackSend(key + ':update'); trackSend(key + ':target'); } } };
}
