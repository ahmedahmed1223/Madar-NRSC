import { useLayoutEffect, useRef, useState } from 'react';
import { dataStore, type WriteOutcome } from '../../services/dataStore';
import { fieldDeskMessage, sendFieldBreaking, type FieldBreakingInput } from '../../services/newsReview';
import { notify } from '../../services/notify';

interface FieldDraft {
  draftKey: string;
  draftSnapshot: string;
  persistDraft: () => boolean;
  onConfirmed: (snapshot: string) => boolean;
  hasFullOnlyChanges: boolean;
}

type Attempt = { id: string; snapshot?: string };

// A scoped row ID is enough to follow a pending write after reload. The sync store owns the data.
function trackSend(key: string, id?: string) {
  try {
    if (id) sessionStorage.setItem(key, id);
    else sessionStorage.removeItem(key);
  } catch { /* The live form still works with storage disabled. */ }
}

export function useFieldSubmission(userId: string, input: FieldBreakingInput, draft: FieldDraft) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState('');
  const [savedId, setSavedId] = useState('');
  const key = 'madar-field-receipt:' + draft.draftKey;
  const activeKey = useRef('');
  const attempt = useRef<Attempt | undefined>(undefined);
  const confirmed = savedId && dataStore.confirmedRow('news', savedId)?.d;
  const alreadySent = Boolean(confirmed && confirmed.authorId === userId && confirmed.title === input.title.trim() &&
    confirmed.summary === input.line.trim() && (confirmed.locationName || '') === input.locationName.trim() &&
    JSON.stringify(confirmed.mediaIds ?? []) === JSON.stringify(input.mediaIds));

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
    if (!result.ok) {
      trackSend(key);
      setError(result.message || 'رفض الخادم الإرسال. بقي النص في النموذج.');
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
    try { id = sessionStorage.getItem(key); } catch { /* No storage. */ }
    setSavedId('');
    setPending('');
    setError(null);
    if (id && dataStore.hasPendingWrite('news', id)) {
      attempt.current = { id };
      setPending('بانتظار تأكيد الحفظ من الخادم.');
    } else if (id && dataStore.confirmedRow('news', id)?.d?.authorId === userId) {
      setSavedId(id);
    }
    return () => { activeKey.current = ''; attempt.current = undefined; };
  }, [key, userId]);

  useLayoutEffect(() => dataStore.subscribe(event => {
    // The sync store emits confirmation before replacing the local row with the server receipt.
    if (event.type === 'write-confirmation' && event.collection === 'news' && event.id === attempt.current?.id) {
      queueMicrotask(() => settle(event.id, event.outcome));
    }
  }));

  const send = async () => {
    if (activeKey.current !== key || attempt.current || alreadySent) return;
    draft.persistDraft();
    const item = sendFieldBreaking(input);
    attempt.current = { id: item.id, snapshot: draft.hasFullOnlyChanges ? undefined : draft.draftSnapshot };
    trackSend(key, item.id);
    setSavedId('');
    settle(item.id, await dataStore.awaitWrite('news', item.id));
  };

  return { error, setError, savedId, pending, alreadySent, send, forget: () => { if (!pending) trackSend(key); } };
}
