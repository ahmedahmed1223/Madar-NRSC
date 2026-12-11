import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { dataStore } from '../../services/dataStore';
import { acceptTransfer, discoverTransfers, offerTransfer, type TransferDiscovery, type TransferIntent } from '../../services/handoverTransfer';
import { confirmDialog } from '../../services/dialogs';
import { ApiError } from '../../services/http';
import { newId } from '../../shared/ids';

const control = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
const action = 'min-h-11 scroll-mb-28 rounded-lg bg-blue-600 px-3 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50';
const statusLabels = { pending: 'بانتظار قبول المستلم', scheduled: 'متاح عند بدء الوردية', accepted: 'قُبلت المسؤولية' };
const listen = (callback: () => void) => dataStore.subscribe(callback);
const expiryLabel = (iso: string) => new Date(iso).toLocaleString('ar', { dateStyle: 'short', timeStyle: 'short' });

export function HandoverTaskTransfers({ publicationId, userId, isOnline }: { publicationId: string; userId: string; isOnline: boolean }) {
  const dbId = useSyncExternalStore(listen, () => dataStore.workspaceDatabase(userId));
  if (!dbId || !isOnline) return null;
  return <TransferPanel key={`${dbId}:${userId}:${publicationId}`} {...{ dbId, publicationId, userId }} />;
}

function TransferPanel({ dbId, userId, publicationId }: { dbId: string; userId: string; publicationId: string }) {
  const labelId = useId();
  const [data, setData] = useState<TransferDiscovery | null>(null);
  const [options, setOptions] = useState<TransferDiscovery['recipients']>([]);
  const [taskId, setTaskId] = useState('');
  const [recipientId, setRecipientId] = useState('');
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const [retry, setRetry] = useState(false);
  const [busy, setBusy] = useState(false);
  const refreshRef = useRef<AbortController | null>(null);
  const optionRef = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);
  const intent = useRef<TransferIntent | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  const disabledHere = useRef(false);
  const generation = useRef(0);
  const valid = useCallback(() => dataStore.workspaceDatabase(userId) === dbId, [dbId, userId]);
  const refresh = useCallback(async (mask = true) => {
    if (disabledHere.current || !valid()) return;
    if (mask) {
      ++generation.current;
      optionRef.current?.abort();
      setData(null);
      setOptions([]);
      setTaskId('');
      setRecipientId('');
      setSelectedVersion(null);
    }
    const controller = new AbortController();
    refreshRef.current?.abort();
    refreshRef.current = controller;
    try {
      const result = await discoverTransfers({ dbId, userId }, publicationId, '', controller.signal);
      if (!controller.signal.aborted && valid() && result.scope.userId === userId && result.scope.dbId === dbId) {
        setData(result);
        setRetry(false);
      }
    } catch (error) {
      if (controller.signal.aborted || !valid()) return;
      if (error instanceof ApiError && error.status === 404) disabledHere.current = true;
      setData(null);
      setOptions([]);
      setTaskId('');
      setRecipientId('');
      setRetry(!disabledHere.current);
    }
  }, [dbId, publicationId, userId, valid]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void refresh();
    const stop = dataStore.subscribe(event => {
      if (event.type === 'server-revision') void refresh();
      if (event.type === 'storage-warning' || (event.type === 'sync-status' && (!event.online || event.browserOnline === false))) {
        ++generation.current;
        refreshRef.current?.abort();
        optionRef.current?.abort();
        setData(null);
        setOptions([]);
        setRetry(true);
      }
    });
    const timer = window.setInterval(() => {
      if (!document.hidden && !document.activeElement?.closest('[data-handover-transfer-fields]')) void refresh(false);
    }, 12_000);
    return () => {
      controller.abort();
      refreshRef.current?.abort();
      optionRef.current?.abort();
      mutation.current?.abort();
      stop();
      window.clearInterval(timer);
    };
  }, [refresh]);

  async function chooseTask(id: string) {
    setTaskId(id);
    setRecipientId('');
    setOptions([]);
    const version = data?.issuerTasks.find(task => task.id === id)?.version ?? null;
    setSelectedVersion(version);
    optionRef.current?.abort();
    if (version === null) return;
    const controller = new AbortController();
    optionRef.current = controller;
    try {
      const found = await discoverTransfers({ dbId, userId }, publicationId, id, controller.signal);
      if (!controller.signal.aborted && valid() && found.scope.userId === userId && found.scope.dbId === dbId) {
        const current = found.issuerTasks.find(task => task.id === id);
        if (current?.version === version) setOptions(found.recipients);
        else setNotice('تغيّرت المهمة. اخترها من جديد.');
      }
    } catch {
      if (!controller.signal.aborted) setNotice('تعذّر التحقق من المستلمين. أعد اختيار المهمة.');
    }
  }

  async function change(kind: 'issue' | 'accept', offerId?: string) {
    if (!valid() || !data || mutation.current || lifetime.current?.signal.aborted) return;
    const owner = lifetime.current;
    const issuedGeneration = generation.current;
    const candidate = options.find(row => row.id === recipientId);
    const selected = data.issuerTasks.find(task => task.id === taskId && task.version === selectedVersion);
    if (kind === 'issue' && (!candidate || !selected)) return;
    if (kind === 'accept') {
      if (!data.offers.some(row => row.id === offerId && row.role === 'recipient' && row.state === 'pending')) return;
      const confirmedEntry = dataStore.workspaceEntryScope(userId);
      const confirmedRoute = window.location.pathname;
      const isConfirmedEntryCurrent = () => Boolean(confirmedEntry) &&
        dataStore.workspaceEntryScope(userId) === confirmedEntry &&
        window.location.pathname === confirmedRoute;
      const approved = await confirmDialog({
        title: 'قبول مسؤولية هذه المهمة',
        message: 'موعد التسليم لا يتغير. لا تنتقل إليك تذكيرات المسؤول السابق، ولا يتغير استلام الوردية بقبول المهمة.',
        confirmLabel: 'تأكيد نقل المسؤولية', cancelLabel: 'العودة', focusCancel: true,
      });
      if (!approved || !valid() || !isConfirmedEntryCurrent()) return;
      // A separate shift acknowledgement can advance the shared server revision
      // while this dialog is open. Re-read the exact recipient offer before acting
      // instead of silently dropping a valid confirmation or trusting stale state.
      if (generation.current !== issuedGeneration || owner?.signal.aborted) {
        try {
          // This read is independent of the panel's lifetime: the user has already
          // confirmed. A remount or acknowledgement can abort the old panel while
          // the global dialog is open, so prove the same offer again before sending.
          const latest = await discoverTransfers({ dbId, userId }, publicationId, '', new AbortController().signal);
          const stillPending = latest.scope.userId === userId && latest.scope.dbId === dbId &&
            latest.offers.some(row => row.id === offerId && row.role === 'recipient' && row.state === 'pending');
          if (!valid() || !isConfirmedEntryCurrent()) return;
          if (!owner?.signal.aborted) setData(latest);
          if (!stillPending) {
            if (!owner?.signal.aborted) setNotice('تغيّر عرض المسؤولية أو لم يعد متاحًا. راجع الحالة الحالية قبل المتابعة.');
            return;
          }
        } catch {
          if (!valid()) return;
          if (!owner?.signal.aborted) {
            setNotice('تعذّر إعادة التحقق من عرض المسؤولية بعد تحديث الوردية. أعد التحقق قبل المتابعة.');
            void refresh();
          }
          return;
        }
      }
    }
    const controller = new AbortController();
    mutation.current = controller;
    setBusy(true);
    setNotice('');
    try {
      if (kind === 'issue' && selected && candidate) {
        const previous = intent.current;
        const next = previous?.taskId === selected.id && previous.recipientId === candidate.id &&
          previous.expectedTaskVersion === selected.version ? previous : {
          taskId: selected.id, expectedTaskVersion: selected.version, recipientId: candidate.id,
          expiresAt: candidate.expiresAt, requestId: newId('handover-offer'),
        };
        intent.current = next;
        await offerTransfer({ dbId, userId }, publicationId, next, controller.signal);
        intent.current = null;
      } else if (offerId) {
        await acceptTransfer({ dbId, userId }, publicationId, offerId, controller.signal);
      }
      if (!controller.signal.aborted && valid()) {
        setNotice(kind === 'issue' ? 'حُفظ العرض دون تغيير المسؤول.' : 'تم نقل المسؤولية بعد تأكيدك.');
        await refresh();
      }
    } catch (error) {
      if (controller.signal.aborted || !valid()) return;
      if (error instanceof ApiError && (error.status === 404 || error.status === 409 || error.status === 400)) intent.current = null;
      setNotice(error instanceof ApiError && error.status === 409 ? 'تغيّر العرض أو المهمة، أو بلغ التسليم الحد الأقصى للعروض. راجع القائمة.' :
        error instanceof ApiError && error.status === 404 ? 'لم يعد العرض متاحًا.' : 'لم يؤكد الخادم النتيجة. راجع القائمة قبل إعادة المحاولة.');
      await refresh();
    } finally {
      if (mutation.current === controller) mutation.current = null;
      if (!controller.signal.aborted && valid()) setBusy(false);
    }
  }

  if (!data && !notice && !retry) return null;
  if (data && !data.offers.length && !data.issuerTasks.length && !notice && !retry) return null;
  return <section aria-labelledby={labelId} className="space-y-3 border-t border-slate-200 pt-4">
    <h3 id={labelId} className="text-sm font-bold text-slate-900">مسؤولية المهام</h3>
    <p className="text-sm text-slate-700">هذا القسم منفصل عن تأكيد استلام الوردية. لا تنتقل مهمة إلا بعد موافقة المستلم على عرضها.</p>
    {notice && <p role="status" className="text-sm text-slate-700">{notice}</p>}
    {retry && <button type="button" className={action} onClick={() => { void refresh(); }}>إعادة التحقق من العروض</button>}
    {!!data?.offers.length && <ul className="divide-y divide-slate-200">
      {data.offers.map(offer => <li key={offer.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
        <div className="min-w-0">
          <p className="break-words text-sm font-bold text-slate-900">{offer.title}</p>
          <p className="break-words text-sm text-slate-700">{statusLabels[offer.state]}{offer.recipientName ? ` · ${offer.recipientName}` : ''}</p>
          {offer.state !== 'accepted' && <p className="text-sm text-slate-700">ينتهي: <time dateTime={offer.expiresAt}>{expiryLabel(offer.expiresAt)}</time></p>}
        </div>
        {offer.role === 'recipient' && offer.state === 'pending' &&
          <button type="button" className={action} disabled={busy} onClick={() => { void change('accept', offer.id); }}>اقبل المسؤولية</button>}
      </li>)}
    </ul>}
    {!!data?.issuerTasks.length && <fieldset data-handover-transfer-fields disabled={busy} className="space-y-2 min-w-0">
      <legend className="mb-2 text-sm font-bold text-slate-900">عرض مهمة على مستلم الوردية</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="text-sm font-semibold">المهمة
          <select aria-label="المهمة" className={control} value={taskId} onChange={event => { void chooseTask(event.target.value); }}>
            <option value="">اختر مهمة</option>
            {data.issuerTasks.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}
          </select>
        </label>
        <label className="text-sm font-semibold">المستلم
          <select aria-label="المستلم" className={control} disabled={!options.length} value={recipientId} onChange={event => setRecipientId(event.target.value)}>
            <option value="">اختر مستلمًا</option>
            {options.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </label>
      </div>
      <button type="button" className={action} disabled={!options.some(row => row.id === recipientId)} onClick={() => { void change('issue'); }}>حفظ عرض المسؤولية</button>
    </fieldset>}
  </section>;
}
