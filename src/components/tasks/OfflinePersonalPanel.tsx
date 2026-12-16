import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PersonalTasksView } from '../../views/PersonalTasksView';
import { PersonalNotesView } from '../../views/PersonalNotesView';
import { OfflineMyRosterView } from '../../views/MyRosterView';
import { OfflineMediaQueuePanel } from '../media/OfflineMediaQueuePanel';
import { PinnedNotesDock } from '../notes/PinnedNotesDock';
import { readNoteDrafts, updateNoteDraft, type PersonalNotesModel, type NoteDraftStore } from '../notes/personalNotesModel';
import type { FieldUploadContext } from '../../services/fieldUploadStore';
import { readSavedMyRoster, refreshSavedMyRoster } from '../../services/personalRosterCache';
import { stationWall } from '../../shared/stationTime';
import { preparedModules, type OfflineSnapshotReadiness } from '../../services/offlineWorkspacePreference';
import { changeOfflineWorkspaceData, loadOfflineWorkspaceData, type OfflineWorkLogVault } from '../../services/offlineWorkLog';
import {
  offlineConflictContents, personalWorkspaceRows, readOfflinePersonalWorkspace, resolveOfflinePersonal,
  syncOfflinePersonalWorkspace, writeOfflinePersonal, type OfflinePersonalWorkspace,
} from '../../services/offlinePersonalWorkspace';

export type OfflinePersonalTab = 'achievements' | 'tasks' | 'notes' | 'roster' | 'uploads' | 'sync';
const action = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-100';
const localResult = { ok: false, pending: true, queued: true, message: 'محفوظة على هذا الجهاز · بانتظار المزامنة.' };
const clearFocus = () => undefined;

function cachedUploadContexts({ offlineReferences, configuration }: OfflineWorkLogVault['profile']) {
  const contexts = new Map<string, FieldUploadContext>();
  for (const template of configuration?.templates ?? []) {
    for (const field of template.fields) {
      const kind = field.referenceKind;
      if (field.managerOnly || (kind !== 'news' && kind !== 'task')) continue;
      const index = offlineReferences?.fields[template.id]?.[field.id];
      if (index === undefined) continue;
      for (const row of offlineReferences?.lists[index] ?? []) {
        contexts.set(kind + ':' + row.id, { kind, id: row.id, title: row.label });
      }
    }
  }
  return [...contexts.values()];
}

export function OfflinePersonalPanel({ vault, tab, canSync, isOnline, visible, onPending, onOpenNotes, onReadiness }: {
  vault: OfflineWorkLogVault; tab: OfflinePersonalTab; canSync: boolean; isOnline: boolean; visible: boolean;
  onPending: (count: number) => void;
  onOpenNotes: () => void;
  onReadiness: (value: OfflineSnapshotReadiness) => void;
}) {
  const [state, setState] = useState<OfflinePersonalWorkspace>();
  const [error, setError] = useState('');
  const [noteRefreshPending, setNoteRefreshPending] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [rosterRevision, refreshRoster] = useState(0);
  const [refresh, requestRefresh] = useState(0);
  const [noteFocus, setNoteFocus] = useState<string | null>(null);
  const inFlight = useRef(false);
  const retryNoteRefresh = useRef(false);
  const lastRosterRefresh = useRef(0);
  const lastPersonalRefresh = useRef(0);
  const hasWaiting = useRef(false);
  const ownerId = vault.profile.userId;
  const user = { id: ownerId };
  const pending = Object.entries(state?.pending ?? {});
  hasWaiting.current = pending.some(([, entry]) => !entry.refusal);

  useEffect(() => {
    if (!isOnline) {
      lastRosterRefresh.current = 0;
      lastPersonalRefresh.current = 0;
    }
  }, [isOnline]);

  useEffect(() => { onPending(pending.length); }, [onPending, pending.length]);
  const [rosterCached, setRosterCached] = useState(false);
  useEffect(() => {
    let active = true;
    const today = stationWall(Date.now(), vault.profile.timeZone).date;
    void readSavedMyRoster(vault, { from: today, to: today }).then(result => {
      if (active) setRosterCached(!result.missing.length);
    }).catch(() => { if (active) setRosterCached(false); });
    return () => { active = false; };
  }, [vault, rosterRevision]);
  const modules = preparedModules(state?.snapshot, !!vault.profile.configuration?.templates.length, rosterCached);
  const readiness: OfflineSnapshotReadiness = state?.snapshot
    ? `ready:${modules.filter(item => item.ready).map(item => item.name).join('، ')}`
    : error ? 'unavailable' : 'preparing';
  useEffect(() => { onReadiness(readiness); }, [onReadiness, readiness]);
  useEffect(() => {
    let active = true;
    void readOfflinePersonalWorkspace(vault).then(data => { if (active) setState(data); })
      .catch(() => { if (active) setError('تعذّر قراءة بياناتك المحفوظة على الجهاز.'); });
    return () => { active = false; };
  }, [vault]);

  useEffect(() => {
    if (!canSync || !isOnline) return;
    const controller = new AbortController();
    const sync = async (force = false) => {
      if (document.visibilityState !== 'visible' || inFlight.current) return;
      if (!force && !hasWaiting.current && Date.now() - lastPersonalRefresh.current < 120_000) return;
      inFlight.current = true;
      setSyncing(true);
      try {
        const result = await syncOfflinePersonalWorkspace(
          vault, AbortSignal.any([controller.signal, AbortSignal.timeout(18_000)]), retryNoteRefresh.current,
        );
        if (controller.signal.aborted) return;
        setState(result);
        if (result.onlineNotesReady !== undefined) {
          setNoteRefreshPending(!result.onlineNotesReady);
          retryNoteRefresh.current = !result.onlineNotesReady;
        }
        setError('');
        lastPersonalRefresh.current = Date.now();
        if (result.snapshot?.roster && Date.now() - lastRosterRefresh.current > 300_000) {
          lastRosterRefresh.current = Date.now();
          void refreshSavedMyRoster(vault, AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]))
            .then(() => { if (!controller.signal.aborted) refreshRoster(value => value + 1); })
            .catch(() => { lastRosterRefresh.current = 0; if (!controller.signal.aborted) refreshRoster(value => value + 1); });
        }
      } catch (error) {
        if (!controller.signal.aborted) setError(error instanceof TypeError || error instanceof DOMException
          ? 'الاتصال ضعيف. ستُعاد محاولة المزامنة تلقائيًا.'
          : error instanceof Error ? error.message : 'تعذّرت مزامنة بياناتك.');
      } finally {
        inFlight.current = false;
        if (!controller.signal.aborted) setSyncing(false);
      }
    };
    const resume = () => { void sync(); };
    const timer = window.setInterval(resume, 15_000);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    void sync(true);
    return () => {
      controller.abort();
      setSyncing(false);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', resume);
    };
  }, [vault, canSync, isOnline, refresh]);

  if (!state) return tab === 'achievements' ? null : <p role={error ? 'alert' : 'status'}>{error || 'جارٍ فتح البيانات المحفوظة…'}</p>;
  const model: PersonalNotesModel = {
    notes: personalWorkspaceRows(state, 'personalNotes'),
    save: async input => { setState(await writeOfflinePersonal(vault, state, { collection: 'personalNotes', id: input.id, input })); return localResult; },
    remove: async id => { setState(await writeOfflinePersonal(vault, state, { collection: 'personalNotes', id })); return localResult; },
    loadDrafts: async () => {
      const value = await loadOfflineWorkspaceData<NoteDraftStore>(vault, 'note-draft');
      if (!value || Array.isArray(value)) return readNoteDrafts(value);
      return readNoteDrafts(await changeOfflineWorkspaceData<NoteDraftStore>(vault, 'note-draft',
        current => current ? readNoteDrafts(current) : null));
    },
    storeDraft: async (id, draft, expected) => {
      await changeOfflineWorkspaceData<NoteDraftStore>(vault, 'note-draft', current => updateNoteDraft(current, id, draft, expected));
    },
    syncStatus: id => {
      const operation = state.pending['personalNotes:' + id];
      if (operation) return operation.refusal ? 'تحتاج مراجعة في المزامنة' : 'بانتظار المزامنة';
      const receipt = state.receipts?.find(row => row.collection === 'personalNotes' && row.id === id);
      return receipt ? 'آخر تأكيد إرسال ' + new Date(receipt.at).toLocaleString('ar') : 'آخر نسخة من الخادم';
    },
  };
  const withDock = (content?: ReactNode) => <>{content}{state.snapshot && <PinnedNotesDock key="offline-dock"
    model={{ notes: model.notes, save: model.save, open: id => { setNoteFocus(id ?? null); onOpenNotes(); } }} />}</>;
  if (tab === 'achievements') return withDock();
  const notices = <>
    {error && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{error}</p>}
    {noteRefreshPending && <p role="status" className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700">
      حُفظت الملاحظات على الخادم، لكن لم يتأكد تحديث «ملاحظاتي». أعد المحاولة من تبويب «المزامنة» دون إعادة إنشاء الملاحظة.
    </p>}
    {syncing && visible && <p role="status" className="text-sm text-slate-600">جارٍ مزامنة البيانات الشخصية…</p>}
  </>;

  if (tab === 'uploads') return withDock(<>{notices}{state.snapshot?.media
    ? <OfflineMediaQueuePanel userId={ownerId} dbId={vault.profile.dbId} stationId={vault.profile.stationId} offline={!canSync || !isOnline}
      contexts={cachedUploadContexts(vault.profile)} />
    : <p className="text-sm">رفع الوسائط غير متاح في البيانات المجهزة لهذا الحساب.</p>}</>);
  if (tab === 'roster') return withDock(<>{notices}{state.snapshot?.roster
    ? <OfflineMyRosterView vault={vault} revision={rosterRevision} />
    : <p className="text-sm">جهّز جدول دوامك من هذا الجهاز أثناء الاتصال.</p>}</>);
  if (tab === 'sync') return withDock(<section className="grid gap-3" aria-labelledby="offline-sync-title">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="offline-sync-title" className="font-bold">مزامنة البيانات الشخصية</h2>
      <button type="button" className={action} disabled={!canSync || !isOnline || syncing} onClick={() => { retryNoteRefresh.current = true; requestRefresh(value => value + 1); }}>المزامنة الآن</button>
    </div>
    {notices}
    <ul aria-label="جاهزية الأقسام دون اتصال" className="flex flex-wrap gap-2 text-xs">
      {modules.map(item => <li key={item.name} className="rounded-md border px-2 py-1">
        {item.name} · {item.ready ? 'جاهز' : 'غير مجهّز'}
      </li>)}
    </ul>
    {!!state.receipts?.length && <details>
      <summary className="cursor-pointer text-sm font-semibold">إيصالات الإرسال المؤكدة ({state.receipts.length})</summary>
      <ol className="max-h-56 overflow-auto text-xs">
        {state.receipts.map((receipt, index) => <li className="py-1" key={index}>
          {receipt.collection === 'personalNotes' ? 'ملاحظة' : 'مهمة'} · {receipt.action === 'delete' ? 'حذف' : 'حفظ'} ·
          {' '}{receipt.id} · النسخة {receipt.revision} · {new Date(receipt.at).toLocaleString('ar')}
        </li>)}
      </ol>
    </details>}
    <p className="text-sm">{state.updatedAt
      ? <>آخر تحديث <time dateTime={new Date(state.updatedAt).toISOString()}>{new Date(state.updatedAt).toLocaleString('ar')}</time></>
      : 'لم تُجهّز بيانات العمل الشخصية على هذا الجهاز بعد.'}</p>
    {state.snapshot && pending.length === 0 && <p role="status">لا توجد تغييرات شخصية تنتظر المزامنة.</p>}
    {pending.map(([key, entry]) => {
      const { local, server } = offlineConflictContents(entry);
      const label = local?.title || server?.title || state.snapshot?.collections[entry.operation.c].find(row => row.id === entry.operation.id)?.d?.title;
      const act = (choice: 'local' | 'server' | 'copy') => {
        void resolveOfflinePersonal(vault, key, entry.token, choice).then(setState)
          .catch(issue => setError(issue instanceof Error ? issue.message : 'تعذّر حفظ الاختيار.'));
      };
      const preview = (record: typeof local) => !record ? '—' : <>
        <strong>{record.title}</strong>
        {'body' in record && <p className="whitespace-pre-wrap break-words">{record.body}</p>}
        {'notes' in record && <p className="whitespace-pre-wrap break-words">{record.notes}</p>}
      </>;
      return <article key={key} className="grid gap-2 rounded-lg border border-slate-200 bg-white p-3 text-sm">
        <h3 className="font-bold">{label || (entry.operation.c === 'personalTasks' ? 'مهمة شخصية' : 'ملاحظة شخصية')}</h3>
        <p>{entry.refusal?.message ?? 'محفوظ على الجهاز · بانتظار تأكيد الخادم'}</p>
        {entry.refusal && <>
          {entry.refusal.current && <div className="grid min-w-0 gap-2 sm:grid-cols-2">
            <div className="min-w-0 rounded-md bg-slate-50 p-2"><h4 className="mb-1 text-xs text-slate-600">نسخة الجهاز</h4>{preview(local)}</div>
            <div className="min-w-0 rounded-md bg-slate-50 p-2"><h4 className="mb-1 text-xs text-slate-600">نسخة الخادم</h4>{preview(server)}</div>
          </div>}
          <div className="flex flex-wrap gap-2">
            {entry.refusal.code === 'CONFLICT' && entry.refusal.current && <button type="button" className={action} onClick={() => act('local')}>إرسال تغيير الجهاز</button>}
            {local && ['CONFLICT', 'NOT_FOUND'].includes(entry.refusal.code) && <button type="button" className={action} onClick={() => act('copy')}>حفظ كنسخة جديدة</button>}
            <button type="button" className={action} onClick={() => act('server')}>تجاهل تغيير الجهاز</button>
          </div>
        </>}
      </article>;
    })}
  </section>);

  if (!state.snapshot) return <>{notices}<p className="text-sm">افتح مساحة العمل أثناء الاتصال لتجهيز بياناتك لهذا الجهاز.</p></>;
  if (tab === 'tasks') return withDock(<>{notices}{state.snapshot.tasks ? <PersonalTasksView userId={ownerId} onClearFocus={clearFocus} model={{
    tasks: personalWorkspaceRows(state, 'personalTasks'),
    save: async (id, input) => { setState(await writeOfflinePersonal(vault, state, { collection: 'personalTasks', id, input })); return localResult; },
    remove: async id => { setState(await writeOfflinePersonal(vault, state, { collection: 'personalTasks', id })); return localResult; },
  }} /> : <p className="text-sm">المهام الشخصية غير متاحة لهذا الحساب.</p>}</>);

  return withDock(<>{notices}<PersonalNotesView currentUser={user} model={model} focusId={noteFocus} onClearFocus={() => setNoteFocus(null)} /></>);
}
