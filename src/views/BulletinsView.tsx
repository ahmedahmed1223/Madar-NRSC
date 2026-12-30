import { UserNameSelect } from '../components/common/UserNameSelect';
import { GregorianDateField } from '../components/common/GregorianDateReadback';
import { BulletinImportWizard } from '../components/bulletins/BulletinImportWizard';
import { appLocale } from '../shared/dateFormat';
import { ManagerWorkQueue, type WorkspaceDestination } from '../components/bulletins/ManagerWorkQueue';
import { confirmDialog } from '../services/dialogs';
import { BulletinWorkspaceTabs } from '../components/bulletins/BulletinWorkspaceTabs';
import { navigateTo } from '../services/uiEvents';
import { ApprovalChainEditor } from '../components/bulletins/ApprovalChainEditor';
import { confirmSaved } from '../services/confirmSave';
import { saveConfirmedBulletinFormat } from '../services/bulletinFormatSave';
import { newId } from '../shared/ids';
import { notify } from '../services/notify';
import React, { useEffect, useState } from 'react';
import { dataStore } from '../services/dataStore';
import { CalendarClock, ChevronLeft, ChevronRight, FileSpreadsheet, Plus, Search, Trash2, Edit2, X } from 'lucide-react';
import type { User } from '../types';
import { apiService } from '../services/api';
import { ProductionNameField } from '../components/common/ProductionNameField';
import { SkeletonRows } from '../components/common/SkeletonRows';
import { RbacService } from '../services/rbacService';
import { useLiveData } from '../hooks/useLiveData';
import { useAirConnection } from '../hooks/useAirConnection';
import { useFormDraft } from '../hooks/useFormDraft';
import { useFieldIssues } from '../hooks/useFieldIssues';
import { useUiStyle } from '../hooks/useUiStyle';
import { FormPage } from '../components/common/FormPage';
import { moveInArray, SortableItem, SortableList, SortableScope } from '../components/dnd/Sortable';
import { addDaysIso, stationTimeZone } from '../shared/dates';
import { matchesQuery } from '../shared/search';
import { assignedWorkOnly } from '../shared/assignedWork';
import { stationClock, timingDelta } from '../shared/bulletinReadiness';
import { AR, countLabel } from '../shared/arabicPlural';
import {
  Bulletin,
  BULLETIN_STATUSES,
  type BulletinStatus,
  bulletinKindsOf,
  bulletinStoryChoice,
  bulletinStoryChoices,
  bulletinStoryOptionLabel,
  BulletinFormat,
  BulletinKind,
  bulletinKindName,
  bulletinTiming,
  mmss,
  STORY_TYPES,
} from '../shared/bulletins';

interface Props {
  trashLink?: React.ReactNode;
  currentUser: User;
  onOpenBulletin: (id: string, edit?: boolean) => void;
}

const DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const addDays = addDaysIso;

function useBroadcastDay(zone: string) {
  const [today, setToday] = useState(() => stationClock(zone).date);
  useEffect(() => {
    let timer: number;
    const refresh = () => {
      window.clearTimeout(timer);
      const now = new Date();
      setToday(stationClock(zone, now).date);
      timer = window.setTimeout(refresh, 60_000 - now.getTime() % 60_000);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [zone]);
  return today;
}

const dayLabel = (date: string, today: string) => {
  if (date === today) return 'اليوم';
  if (date === addDays(today, 1)) return 'غداً';
  if (date === addDays(today, -1)) return 'أمس';
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(appLocale(), { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
};

interface NewForm {
  pendingId: string;
  title: string;
  kind: BulletinKind;
  date: string;
  startTime: string;
  minutes: string;
  editorId: string;
  anchors: string;
  editorChosen?: boolean;
  presentersChosen?: boolean;
  studioName: string;
  start: 'BLANK' | 'FORMAT';
  formatId: string;
}

type FormatDraft = Omit<BulletinFormat, 'plannedSeconds' | 'anchors'> & { minutes: string; anchorsText: string };

const STATUS_TONE: Record<string, string> = {
  PLANNING: 'bg-slate-100 text-slate-600',
  ON_AIR: 'bg-red-600 text-white',
  DONE: 'bg-emerald-50 text-emerald-700',
};

export const BulletinsView: React.FC<Props> = ({ trashLink, currentUser, onOpenBulletin }) => {
  const { isClassic } = useUiStyle();
  useLiveData(['bulletins', 'bulletinStories', 'bulletinFormats', 'onAir', 'settings', 'roles', 'users']);
  const connected = useAirConnection();
  const settings = apiService.getSettings();
  const canManage = RbacService.hasPermission(currentUser, 'bulletins.manage');
  const canImport = RbacService.hasPermission(currentUser, 'bulletins.import_excel') &&
    !assignedWorkOnly(permission => RbacService.hasPermission(currentUser, permission));
  const [tab, setTab] = useState<'DAY' | 'FORMATS' | 'WORK'>('DAY');
  const zone = stationTimeZone(settings.defaultTimezone) ?? 'UTC';
  const today = useBroadcastDay(zone);
  const filterKey = 'madar:bulletin-filter:' + JSON.stringify([dataStore.workspaceDatabase(currentUser.id), currentUser.id]);
  const [saved] = useState(() => {
    try {
      const value = JSON.parse(sessionStorage.getItem(filterKey) || 'null');
      sessionStorage.removeItem(filterKey);
      return value && /^\d{4}-\d{2}-\d{2}$/.test(value.date) && [1, 7, 14, 30].includes(value.days) ? value : null;
    } catch { return null; }
  });
  const [days, setDays] = useState<number>(saved?.days ?? 1);
  const [selectedDate, setSelectedDate] = useState<string | undefined>(saved?.date);
  const date = selectedDate ?? today;
  const dates = React.useMemo(() => Array.from({ length: days }, (_, index) => addDays(date, index)), [date, days]);
  const rangeKey = date + '/' + days;
  const setDate = (value: string) => setSelectedDate(value === today ? undefined : value);
  const [form, setForm] = useState<NewForm | null>(null);
  const [creationIssue, setCreationIssue] = useState('');
  const fields = useFieldIssues(!!form);
  const bulletinDraft = useFormDraft<NewForm | null>(`bulletin:new:${filterKey}`, !!form, form, recovered => {
    fields.reset();
    setCreationIssue('');
    setForm(recovered);
  });
  const [formatDraft, setFormatDraft] = useState<FormatDraft | null>(null);
  const formatAttempt = React.useRef({ id: '', version: 0 });
  const [savingFormat, setSavingFormat] = useState(false);
  const [formatIssue, setFormatIssue] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [query, setQuery] = useState<string>(typeof saved?.query === 'string' ? saved.query : '');
  const [status, setStatus] = useState<BulletinStatus | ''>(BULLETIN_STATUSES.find(item => item.id === saved?.status)?.id ?? '');
  const [attempt, setAttempt] = useState(0);
  const [dayRead, setDayRead] = useState<{ date: string; ok: boolean }>();
  useEffect(() => {
    const controller = new AbortController();
    setDayRead(undefined);
    void (async () => {
      for (const day of dates) {
        if (controller.signal.aborted) return;
        await dataStore.searchCollection('bulletins', day, controller.signal);
        while (!controller.signal.aborted && dataStore.collectionSearchHasMore('bulletins', day)) {
          if (!await dataStore.loadMoreSearchCollection('bulletins', day)) throw new Error('توقف تحميل النشرات');
        }
      }
    })()
      .then(() => { if (!controller.signal.aborted) setDayRead({ date: rangeKey, ok: true }); })
      .catch(() => { if (!controller.signal.aborted) setDayRead({ date: rangeKey, ok: false }); });
    return () => controller.abort();
  }, [dates, rangeKey, attempt]);
  const openRundown = async (id: string, edit = false, destination?: WorkspaceDestination) => {
    try {
      await dataStore.loadCollectionContext('bulletins', id);
      try {
        sessionStorage.setItem(filterKey, JSON.stringify({ date, days, query, status }));
        if (destination?.kind === 'story') sessionStorage.setItem('madar-open-bulletin-story', destination.storyId);
        if (destination?.kind === 'readiness') sessionStorage.setItem('madar-focus-bulletin-readiness', id);
      } catch {
        // Opening the rundown still works if browser storage is unavailable.
      }
      onOpenBulletin(id, edit);
    } catch (error) {
      flash(false, error instanceof Error ? error.message : 'تعذر تحميل سياق النشرة');
    }
  };

  const flash = (ok: boolean, text: string) => {
    setMessage({ ok, text });
    window.setTimeout(() => setMessage(null), 5000);
  };

  const formats = apiService.getBulletinFormats();
  const bulletins = apiService
    .getBulletins()
    .filter((b) => dates.includes(b.date))
    .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime) || a.id.localeCompare(b.id));
  const missing = status ? [] : dates.flatMap(day => apiService.missingScheduledBulletins(day)
    .filter(f => matchesQuery(query, f.name, f.studioName, f.startTime)).map(format => ({ format, day })));
  const users = apiService.getUsers().filter((u) => u.isActive !== false);
  const editors = users.filter((u) => RbacService.hasPermission(u, 'bulletins.edit') || RbacService.hasPermission(u, 'bulletins.approve'));
  const defaultEditor = editors.some(u => u.id === currentUser.id) ? currentUser.id : '';

  const openNew = () => {
    setCreationIssue('');
    setForm({
      pendingId: '',
      title: '',
      kind: 'MAIN',
      date,
      startTime: '20:00',
      minutes: '30',
      editorId: defaultEditor,
      anchors: '',
      studioName: '',
      start: 'BLANK',
      formatId: formats[0]?.id || '',
    });
  };

  const [importing, setImporting] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const submitNew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form || creating) return;
    const title = form.title.trim();
    setCreationIssue('');
    if (!title && !form.pendingId) {
      fields.report('title', 'أدخل عنوان النشرة.', e.currentTarget.querySelector('#bulletin-title'));
      return;
    }
    if (!form.pendingId && form.editorId && !editors.some(user => user.id === form.editorId)) {
      setCreationIssue('المحرر المختار غير متاح. اختر محررًا آخر أو اترك النشرة دون مسؤول.');
      e.currentTarget.querySelector<HTMLSelectElement>('#bulletin-editor')?.focus();
      return;
    }
    const base: Partial<Bulletin> = {
      title,
      kind: form.kind,
      date: form.date,
      startTime: form.startTime,
      plannedSeconds: Math.round(Number(form.minutes) * 60),
      editorId: form.editorId || undefined,
      anchors: form.anchors.split(/[،,]/).map((x) => x.trim()).filter(Boolean),
      studioName: form.studioName.trim() || undefined,
    };
    try {
      // A delayed or offline save already has an ID. Recheck that write instead of creating a second rundown.
      const b = form.pendingId ? { id: form.pendingId, title }
        : form.start === 'FORMAT' && form.formatId ? apiService.createBulletinFromFormat(form.formatId, form.date, { overrides: base }) : apiService.saveBulletin(base);
      // Open the rundown only once the server has stored the bulletin (the form keeps its input otherwise).
      setCreating(true);
      const accepted = form.pendingId && !dataStore.hasPendingWrite('bulletins', b.id)
        ? Boolean(dataStore.confirmedRow('bulletins', b.id))
        : await confirmSaved('bulletins', b.id, `أُنشئت «${b.title}»`);
      if (!accepted) {
        const pendingId = dataStore.hasPendingWrite('bulletins', b.id) ? b.id : '';
        setForm({ ...form, pendingId });
        if (!pendingId) setCreationIssue('تعذر تأكيد حفظ النشرة. راجع قائمة النشرات قبل إعادة المحاولة.');
        setCreating(false);
        return;
      }
      bulletinDraft.clearDraft();
      try {
        // Load the parent and its stories while FormPage still owns the history entry. Closing
        // first triggers an asynchronous history.back() that can race the selected bulletin route.
        await dataStore.loadCollectionContext('bulletins', b.id);
      } catch {
        setCreating(false);
        setForm(null);
        flash(false, 'حُفظت النشرة لكن تعذر فتح الرانداون؛ افتحها من قائمة النشرات.');
        return;
      }
      setCreating(false);
      setForm(null);
      onOpenBulletin(b.id);
    } catch (err: any) {
      setCreating(false);
      setCreationIssue(err?.message || 'تعذر إنشاء النشرة');
    }
  };

  const createScheduled = async (f: BulletinFormat, day: string) => {
    try {
      const b = apiService.createBulletinFromFormat(f.id, day, { scheduled: true });
      await confirmSaved('bulletins', b.id, `أُنشئت «${f.name}» (${f.startTime})`);
    } catch (err: any) {
      flash(false, err?.message || 'تعذر إنشاء النشرة');
    }
  };

  const pickFormatForForm = (id: string) => {
    const f = formats.find((x) => x.id === id);
    if (!f || !form) return;
    fields.reset();
    setForm({
      ...form,
      start: 'FORMAT',
      formatId: id,
      kind: f.kind,
      startTime: f.startTime,
      minutes: String(Math.round(f.plannedSeconds / 60)),
      editorId: form.editorChosen ? form.editorId : f.editorId || defaultEditor,
      anchors: form.presentersChosen ? form.anchors : (f.anchors || []).join('، '),
      studioName: f.studioName || form.studioName,
      title: form.title || f.name,
    });
  };

  // --- Formats ---------------------------------------------------------------
  const editFormat = (f?: BulletinFormat) => {
    setFormatIssue('');
    formatAttempt.current = f
      ? { id: f.id, version: dataStore.confirmedRow('bulletinFormats', f.id)?.v ?? -1 }
      : { id: newId('fmt'), version: 0 };
    setFormatDraft(
      f
        ? { ...f, minutes: String(Math.round(f.plannedSeconds / 60)), anchorsText: (f.anchors || []).join('، ') }
        : { id: '', name: '', kind: 'MAIN', startTime: '20:00', minutes: '30', days: [], autoCreate: false, anchorsText: '', stories: [{ slug: 'العناوين', type: 'HEADLINES' }] }
    );

  };

  const saveFormat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formatDraft || savingFormat) return;
    setSavingFormat(true);
    setFormatIssue('');
    const { minutes, anchorsText, ...rest } = formatDraft;
    try {
      await saveConfirmedBulletinFormat({
        ...rest,
        id: formatAttempt.current.id,
        plannedSeconds: Math.round(Number(minutes) * 60),
        anchors: anchorsText.split(/[،,]/).map((x) => x.trim()).filter(Boolean),
        stories: rest.stories.filter((s) => s.slug.trim()),
      }, formatAttempt.current.version);
      setFormatDraft(null);
      flash(true, 'حُفظ القالب');
    } catch (err: any) {
      setFormatIssue(err?.message || 'تعذر حفظ القالب');
    } finally {
      setSavingFormat(false);
    }
  };

  const setDraftStory = (i: number, patch: Partial<FormatDraft['stories'][number]>) =>
    formatDraft && setFormatDraft({ ...formatDraft, stories: formatDraft.stories.map((s, j) => (j === i ? { ...s, ...patch } : s)) });

  const broadcasts = new Map(apiService.getOnAirStates().map(s => [s.episodeId, s]));
  const statusOf = (bulletin: Bulletin): BulletinStatus =>
    broadcasts.get(bulletin.id)?.status === 'LIVE' ? 'ON_AIR' : bulletin.status;
  const dayLoading = dayRead?.date !== rangeKey;
  const dayFailed = dayRead?.date === rangeKey && !dayRead.ok;
  const dayFiltered = Boolean(query.trim() || status);
  const visibleBulletins = bulletins.filter(b =>
    (!status || statusOf(b) === status) &&
    matchesQuery(query, b.title, b.editorName, b.anchors.join(' '), b.studioName, b.startTime, b.id, bulletinKindName(b.kind, settings)),
  );

  return (
    <div className={isClassic ? 'space-y-5' : 'space-y-3 sm:space-y-4'} data-testid="bulletins-view">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 flex items-center gap-2">
            النشرات
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-slate-600">خطّط للنشرات من الجدول والقوالب، ورتّب القصص في الرانداون وتابع اعتمادها قبل البث.</p>
        </div>
        <div className="workspace-actions flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {!isClassic && trashLink}
          {(canManage || canImport) && tab === 'DAY' && (
            <>
              {canImport && <button type="button" onClick={() => setImporting(true)}
                className={isClassic
                  ? 'min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-bold'
                  : 'min-h-11 sm:min-h-10 rounded-xl border border-slate-200/90 bg-white px-3.5 text-xs font-bold text-slate-700 shadow-2xs transition-colors hover:bg-slate-50 whitespace-nowrap'}>
                <FileSpreadsheet className="me-1.5 inline-block size-4" aria-hidden="true" />استيراد من Excel
              </button>}
              {canManage && <button type="button" onClick={openNew}
                className={isClassic
                  ? 'flex items-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-xs self-start sm:self-auto'
                  : 'inline-flex items-center gap-1.5 min-h-11 sm:min-h-10 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-2xs transition-colors whitespace-nowrap'}>
                <Plus className="w-4 h-4" /> نشرة جديدة
              </button>}
            </>
          )}
          {tab === 'FORMATS' && (
            <>
              {RbacService.hasPermission(currentUser, 'system.settings') && <button type="button" onClick={() => navigateTo.emit('/settings/bulletins')}
                className={isClassic
                  ? 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-slate-800 hover:bg-slate-50'
                  : 'min-h-11 sm:min-h-10 rounded-xl border border-slate-200/90 bg-white px-3.5 text-xs font-bold text-slate-700 shadow-2xs transition-colors hover:bg-slate-50 whitespace-nowrap'}>
                إدارة أنواع النشرات
              </button>}
              {canManage && <button type="button" onClick={() => editFormat()}
                className={isClassic
                  ? 'flex items-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-xs self-start sm:self-auto'
                  : 'inline-flex items-center gap-1.5 min-h-11 sm:min-h-10 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-2xs transition-colors whitespace-nowrap'}>
                <Plus className="w-4 h-4" /> قالب جديد
              </button>}
            </>
          )}
        </div>
      </div>

      <BulletinWorkspaceTabs selected={tab} onChange={setTab} />

      {message && (
        <p role="status" className={`text-xs font-bold rounded-xl p-2.5 border ${message.ok ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-rose-50 text-rose-700 border-rose-200'}`}>
          {message.text}
        </p>
      )}

      <div role="tabpanel" id="bulletin-workspace-panel" aria-labelledby={'bulletin-tab-' + tab} className="min-w-0 space-y-4">
      {tab === 'WORK' && <ManagerWorkQueue currentUser={currentUser}
        onOpen={(id, destination) => openRundown(id, false, destination)}
        onShowSchedule={() => setTab('DAY')} onCreate={canManage ? openNew : undefined} />}
      {tab === 'DAY' && (
        <>
          {isClassic ? (
            <>
              <div role="group" aria-label="تاريخ عرض النشرات" className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 sm:flex sm:flex-wrap">
                <button type="button" onClick={() => setDate(addDays(date, -1))} aria-label="اليوم السابق" className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white hover:bg-slate-50">
                  <ChevronRight className="w-4 h-4" />
                </button>
                <span aria-live="polite" className="text-sm font-bold text-slate-800 text-center sm:min-w-32">{dayLabel(date, today)}</span>
                <button type="button" onClick={() => setDate(addDays(date, 1))} aria-label="اليوم التالي" className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white hover:bg-slate-50">
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <div className="col-span-full flex flex-wrap items-center gap-2">
                  <GregorianDateField type="date" aria-label="التاريخ" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="flex-1 min-w-0 min-h-11 sm:min-h-9 px-3 border border-slate-300 rounded-lg text-sm bg-white" />
                  {date !== today && (
                    <button type="button" onClick={() => setDate(today)} className="min-h-11 sm:min-h-9 px-2 text-sm font-semibold text-blue-700 hover:underline">
                      العودة لليوم
                    </button>
                  )}
                </div>
              </div>

              <div role="group" aria-label="تصفية نشرات اليوم" className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(10rem,0.5fr)_auto] sm:items-end">
                <label className="grid min-w-0 gap-1 text-xs font-semibold text-slate-700">
                  البحث في النشرات
                  <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="اسم النشرة أو المحرر أو المقدم"
                    className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 placeholder:text-slate-600" />
                </label>
                <label className="grid min-w-0 gap-1 text-xs font-semibold text-slate-700">
                  حالة النشرة
                  <select value={status} onChange={event => setStatus(event.target.value as BulletinStatus | '')}
                    className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900">
                    <option value="">كل الحالات</option>
                    {BULLETIN_STATUSES.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </label>
                {dayFiltered && <button type="button" onClick={() => { setQuery(''); setStatus(''); }}
                  className="min-h-11 justify-self-start rounded-lg px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50">مسح التصفية</button>}
              </div>
            </>
          ) : (
            <div className="midone-toolbar rounded-2xl border border-slate-200/90 bg-white p-2.5 sm:p-3 shadow-2xs flex min-w-0 max-w-full flex-wrap items-center gap-2 sm:gap-3">
              <div role="group" aria-label="تاريخ عرض النشرات" className="flex min-w-0 max-w-full max-sm:w-full flex-wrap items-center gap-2">
                <div className="inline-flex min-w-0 max-w-full max-sm:grow items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 lg:pointer-fine:p-0.5">
                  <button type="button" onClick={() => setDate(addDays(date, -1))} aria-label="اليوم السابق" className="min-h-11 min-w-11 lg:pointer-fine:min-h-9 lg:pointer-fine:min-w-9 inline-flex items-center justify-center rounded-lg text-slate-700 hover:bg-white">
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  <span aria-live="polite" className="min-w-0 text-xs sm:text-sm font-bold text-slate-900 text-center px-1 wrap-anywhere">{dayLabel(date, today)}</span>
                  <button type="button" onClick={() => setDate(addDays(date, 1))} aria-label="اليوم التالي" className="min-h-11 min-w-11 lg:pointer-fine:min-h-9 lg:pointer-fine:min-w-9 inline-flex items-center justify-center rounded-lg text-slate-700 hover:bg-white">
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                </div>
                <GregorianDateField type="date" aria-label="التاريخ" value={date} onChange={(e) => e.target.value && setDate(e.target.value)}
                  className="min-h-11 lg:pointer-fine:min-h-10 min-w-0 max-w-full max-sm:grow px-2 border border-slate-200 rounded-xl text-xs sm:text-sm font-semibold bg-slate-50/70 text-slate-800 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500" />
                {date !== today && (
                  <button type="button" onClick={() => setDate(today)}
                    className="min-h-11 sm:min-h-10 px-3 rounded-xl border border-blue-200 bg-blue-50/70 text-xs font-bold text-blue-700 hover:bg-blue-100 whitespace-nowrap">
                    العودة لليوم
                  </button>
                )}
              </div>

              <div role="group" aria-label="تصفية نشرات اليوم" className="flex min-w-0 max-w-full flex-[1_1_14rem] flex-wrap items-center gap-2">
                <label className="relative min-w-0 max-w-full flex-[1_1_12rem] max-sm:basis-full">
                  <span className="sr-only">البحث في النشرات</span>
                  <Search size={15} aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-slate-500" />
                  <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="النشرة أو المحرر أو المقدم"
                    className="min-h-11 sm:min-h-10 w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50/70 ps-9 pe-3 text-xs sm:text-sm text-slate-900 placeholder:text-slate-500 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500" />
                </label>
                <label className="min-w-0 max-w-full max-sm:flex-1">
                  <span className="sr-only">حالة النشرة</span>
                  <select value={status} onChange={event => setStatus(event.target.value as BulletinStatus | '')}
                    className="min-h-11 lg:pointer-fine:min-h-10 w-full min-w-0 sm:min-w-36 max-w-full rounded-xl border border-slate-200 bg-slate-50/70 ps-3 pe-8 text-xs sm:text-sm font-semibold text-slate-800 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500">
                    <option value="">كل الحالات</option>
                    {BULLETIN_STATUSES.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </label>
                {dayFiltered && <button type="button" onClick={() => { setQuery(''); setStatus(''); }}
                  className="min-h-11 sm:min-h-10 rounded-xl px-3 text-xs font-bold text-blue-700 hover:bg-blue-50 whitespace-nowrap">مسح التصفية</button>}
              </div>
            </div>
          )}
          <label className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            الفترة من التاريخ المحدد
            <select value={days} onChange={event => setDays(Number(event.target.value))} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3">
              <option value={1}>يوم واحد</option><option value={7}>أسبوع</option><option value={14}>أسبوعان</option><option value={30}>30 يومًا</option>
            </select>
            {days > 1 && <span>حتى <bdi>{dates.at(-1)}</bdi></span>}
          </label>
          {dayLoading && <SkeletonRows label="جارٍ تحميل نشرات الفترة…" rows={3} className="rounded-2xl border border-slate-200 bg-white p-4" />}
          {dayFailed && <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3">
            <p role="status" className="text-sm text-amber-900">تعذّر تحديث نشرات التاريخ المحدد. تظهر البيانات المتاحة على الجهاز.</p>
            <button type="button" className="min-h-11 rounded-lg px-2 text-sm font-semibold text-blue-800 hover:bg-white"
              onClick={() => setAttempt(value => value + 1)}>إعادة المحاولة</button>
          </div>}
          {dayFiltered && !dayLoading && <p role="status" className="text-sm text-slate-700">
            النتائج المطابقة: {visibleBulletins.length}{dayFailed ? ' ضمن النشرات المحمّلة' : ''}
          </p>}

          {canManage && !dayLoading && !dayFailed && missing.length > 0 && (
            <section aria-label="نشرات مجدولة" className="p-3.5 rounded-2xl border border-amber-200/90 bg-amber-50/60 shadow-2xs space-y-2">
              <p className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
                <CalendarClock className="w-4 h-4" /> نشرات مجدولة لم تُنشأ بعد ({missing.length})
              </p>
              <div className="flex flex-wrap gap-2">
                {missing.map(({ format: f, day }) => (
                  <button key={day + f.id} type="button" onClick={() => createScheduled(f, day)} className="min-h-11 sm:min-h-9 px-3 py-1.5 rounded-xl bg-white border border-amber-300 text-xs font-bold text-amber-900 hover:bg-amber-100">
                    + {f.name} (<bdi dir="ltr" className="font-mono tabular-nums">{days > 1 && day + ' '}{f.startTime}</bdi>)
                  </button>
                ))}
              </div>
            </section>
          )}

          {visibleBulletins.length === 0 ? (!dayLoading && !dayFailed && (
            <div className={isClassic
              ? 'rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-700'
              : 'rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-600 shadow-2xs'}>
              {dayFiltered
                ? 'لا نشرات تطابق البحث والحالة المحددة.'
                : `لا نشرات في ${days > 1 ? 'هذه الفترة' : dayLabel(date, today)}.${canManage ? ' أنشئ نشرة جديدة أو من قالب.' : ''}`}
            </div>
          )) : (
            <div aria-label="نتائج النشرات" className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {visibleBulletins.map((b) => {
                const complete = dataStore.collectionContextComplete('bulletins', b.id);
                const stories = complete ? apiService.getBulletinStories(b.id) : [];
                const timing = bulletinTiming(b, stories);
                const live = stories.filter((s) => !s.floated && !s.killed);
                const approved = live.filter((s) => s.status === 'APPROVED').length;
                const ready = live.filter((s) => s.status === 'READY').length;
                const status = statusOf(b);
                const isLive = status === 'ON_AIR';
                const broadcast = broadcasts.get(b.id);
                // A day card may have only part of the rundown. Use the last logged title, never a partial index.
                const take = broadcast?.log?.at(-1);
                const current = connected && b.status === 'ON_AIR' && broadcast?.status === 'LIVE' &&
                  !dataStore.hasPendingWrite('onAir', b.id) && !dataStore.hasPendingWrite('bulletins', b.id) &&
                  take?.segmentId === broadcast.currentSegmentId && !take?.endedAt ? take?.title : undefined;
                const delta = timingDelta(timing.overUnder);
                const pct = live.length ? (approved / live.length) * 100 : 0;
                return (
                  <article key={b.id} className={isClassic
                    ? 'min-w-0 rounded-xl border border-slate-200 bg-white'
                    : `midone-work-surface min-w-0 flex flex-col rounded-2xl border bg-white shadow-2xs transition-colors ${status === 'ON_AIR' ? 'border-red-300/90 ring-1 ring-red-200/60' : 'border-slate-200/90 hover:border-blue-300/80'}`}>
                  <button
                    type="button"
                    onClick={() => openRundown(b.id)}
                    aria-label={`فتح ${b.title}${days > 1 ? ' ' + b.date + ' ' + b.startTime : ''}`}
                    className={isClassic
                      ? 'print-text w-full rounded-xl p-4 text-start hover:bg-slate-50 space-y-3'
                      : 'print-text w-full flex-1 rounded-2xl p-3.5 sm:p-4 text-start hover:bg-slate-50/60 transition-colors space-y-3 focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-blue-600'}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <bdi className={isClassic ? 'text-lg font-bold tabular-nums text-slate-800' : 'font-mono text-xl font-bold tabular-nums text-slate-900'} dir="ltr">
                            {days > 1 && b.date + ' '}{b.startTime}
                          </bdi>
                          <span className={isClassic
                            ? 'text-2xs font-bold px-1.5 py-0.5 rounded bg-blue-50 text-blue-700'
                            : 'text-2xs font-bold px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200/60'}>{bulletinKindName(b.kind, settings)}</span>
                        </div>
                        <h3 className={isClassic
                          ? 'mt-1 text-sm font-bold leading-snug text-slate-900 [overflow-wrap:anywhere]'
                          : 'mt-1.5 text-base font-bold leading-snug text-slate-900 [overflow-wrap:anywhere]'} title={b.title}>{b.title}</h3>
                      </div>
                      <span className={`text-2xs font-bold px-2.5 py-0.5 rounded-full shrink-0 ${isLive && !current ? 'bg-amber-50 text-amber-900' : STATUS_TONE[status]}`}>
                        {isLive ? current ? 'على الهواء' : 'البث غير مؤكّد' : status === 'DONE' ? 'أُذيعت' : 'قيد الإعداد'}
                      </span>
                    </div>
                    {current && <p className="text-xs font-bold text-red-800 [overflow-wrap:anywhere]">الآن · {current}</p>}
                    {isClassic ? (
                      <div className="text-2xs text-slate-500 space-y-0.5">
                        <p>المحرر: <strong className="text-slate-700">{b.editorName || '—'}</strong></p>
                        <p>التقديم: <strong className="text-slate-700">{b.anchors.join('، ') || '—'}</strong></p>
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-x-3 gap-y-1 wrap-anywhere text-xs text-slate-600">
                        <span className="min-w-0">
                          المحرر: <strong className="text-slate-800">{b.editorName || '—'}</strong>
                        </span>
                        <span className="min-w-0">
                          التقديم: <strong className="text-slate-800">{b.anchors.join('، ') || '—'}</strong>
                        </span>
                      </div>
                    )}
                    {!complete ? (
                      <p className="text-xs text-slate-600">المخطط <bdi>{mmss(b.plannedSeconds)}</bdi> · افتح النشرة للتحقق من القصص والمدة</p>
                    ) : <>
                      <div className="flex flex-wrap items-center gap-2 text-2xs">
                        <span className="font-bold text-slate-700">{countLabel(live.length, { ...AR.story, zero: 'لا قصص' })}</span>
                        <span className="text-emerald-700 font-bold">{approved} معتمدة</span>
                        {ready > 0 && <span className="text-amber-700 font-bold">{ready} بانتظار الاعتماد</span>}
                        <span
                          className={`font-bold ms-auto ${delta.state === 'OVER' ? 'text-rose-700' : delta.state === 'SHORT' ? 'text-amber-700' : 'text-emerald-700'}`}
                          title={`مجموع زمن القصص مقارنة بمدة النشرة المخططة (${mmss(timing.planned)})`}
                        >
                          <bdi>{delta.text}</bdi>
                        </span>
                      </div>
                      <div className={isClassic ? 'h-1.5 rounded-full bg-slate-100 overflow-hidden' : 'h-2 rounded-full bg-slate-100 overflow-hidden'} aria-hidden>
                        <div className={`h-full transition-[width,background-color] ${isClassic ? 'bg-emerald-500' : approved === live.length && live.length > 0 ? 'bg-emerald-600' : 'bg-blue-600'}`} style={{ width: `${pct}%` }} />
                      </div>
                    </>}
                    {!isClassic && <span aria-hidden="true" className="flex items-center justify-end gap-1 text-xs font-bold text-blue-700">
                      فتح الرانداون <ChevronLeft size={15} />
                    </span>}
                  </button>
                  {!isLive && (canManage || b.editorId === currentUser.id) && <div className={isClassic
                    ? 'flex flex-wrap gap-2 border-t border-slate-200 px-4 py-2'
                    : 'mt-auto flex flex-wrap items-center gap-2 border-t border-slate-100 bg-slate-50/40 px-4 py-2 rounded-b-2xl'}>
                    <button type="button" className="inline-flex min-h-11 sm:min-h-9 items-center gap-1.5 rounded-xl px-2.5 text-xs sm:text-sm font-semibold text-blue-700 hover:bg-blue-50"
                      onClick={() => openRundown(b.id, true)}><Edit2 size={15} aria-hidden="true" /> تعديل النشرة</button>
                    {canManage && <button type="button" disabled={deleting !== null}
                      className="inline-flex min-h-11 sm:min-h-9 items-center gap-1.5 rounded-xl px-2.5 text-xs sm:text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                      onClick={async () => {
                        if (!(await confirmDialog(`نقل «${b.title}» إلى السلة؟`))) return;
                        setDeleting(b.id);
                        try {
                          apiService.deleteBulletin(b.id);
                          await confirmSaved('bulletins', b.id, 'نُقلت النشرة إلى السلة');
                        } catch (error) {
                          flash(false, error instanceof Error ? error.message : 'تعذّر نقل النشرة إلى السلة');
                        } finally {
                          setDeleting(null);
                        }
                      }}><Trash2 size={15} aria-hidden="true" /> نقل إلى السلة</button>}
                  </div>}
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      {tab === 'FORMATS' && (
        <div className="space-y-3">
          <p className="text-xs text-slate-600">
            القالب يحدد بنية النشرة (القصص الثابتة ومددها). حدد أيام البث ليظهر كنشرة مجدولة يُنشئها الديسك بضغطة، أو فعّل «الإنشاء التلقائي» ليُنشئها النظام كل يوم.
          </p>
          {formats.length === 0 && <div className="bg-white p-10 text-center rounded-2xl border border-dashed border-slate-300 text-xs text-slate-500">لا قوالب بعد.</div>}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            {formats.map((f) => (
              <article key={f.id} className={isClassic
                ? 'bg-white p-4 rounded-2xl border border-slate-200 space-y-2'
                : 'midone-work-section bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 shadow-2xs space-y-2.5'}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">{f.name}</h3>
                    <p className="text-2xs text-slate-600 mt-0.5">
                      {bulletinKindName(f.kind, settings)} · <bdi dir="ltr" className="font-mono tabular-nums">{f.startTime}</bdi> · {countLabel(Math.round(f.plannedSeconds / 60), AR.minute)} · {countLabel(f.stories.length, { ...AR.story, zero: 'لا قصص' })}
                    </p>
                  </div>
                  {canManage && (
                    <div className="flex gap-1">
                      <button type="button" onClick={() => editFormat(f)} aria-label={`تعديل ${f.name}`} className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center text-slate-600 hover:text-blue-700 hover:bg-blue-50 rounded-xl">
                        <Edit2 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!(await confirmDialog(`حذف القالب «${f.name}»؟ لن تتأثر النشرات التي أُنشئت منه.`))) return;
                          try {
                            apiService.deleteBulletinFormat(f.id);
                            await confirmSaved('bulletinFormats', f.id, `حُذف القالب «${f.name}»`);
                          } catch (err: any) {
                            notify({ type: 'error', title: 'تعذر حذف القالب', message: err?.message || 'حدث خطأ أثناء الحذف' });
                          }
                        }}
                        aria-label={`حذف ${f.name}`}
                        className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center text-slate-600 hover:text-rose-700 hover:bg-rose-50 rounded-xl"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {f.days.length === 0 ? (
                    <span className="text-2xs px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-600">قالب فقط (غير مجدول)</span>
                  ) : (
                    // Only the days it airs, in words (never colour alone); seven days read as one word.
                    (f.days.length === 7 ? ['يومياً'] : DAY_NAMES.filter((_, i) => f.days.includes(i))).map((d) => (
                      <span key={d} className="text-2xs font-semibold px-2 py-0.5 rounded-full bg-blue-50 text-blue-800">
                        {d}
                      </span>
                    ))
                  )}
                  {f.autoCreate && <span className="text-2xs px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-bold">إنشاء تلقائي</span>}
                </div>
              </article>
            ))}
          </div>
        </div>
      )}

      {/* New bulletin */}
      </div>

      {importing && canImport && <BulletinImportWizard defaultDate={date} onCancel={() => setImporting(false)} onImported={async result => {
        try {
          await dataStore.loadCollectionContext('bulletins', result.id);
        } catch {
          setImporting(false);
          flash(false, 'حُفظت النشرة. افتحها من قائمة النشرات بعد تحديث الصفحة.');
          return;
        }
        setImporting(false);
        if (result.tasks > 0) void dataStore.pull();
        const tasks = result.completedTasks
          ? ` وسُجّل ${result.completedTasks} إنجاز في سجل العمل`
          : result.tasks ? ` وأُضيف ${result.tasks} تكليف` : '';
        notify({ type: 'success', title: 'حُفظت النشرة', message: `استُوردت ${result.stories} فقرة${tasks}.` });
        onOpenBulletin(result.id);
      }} />}
      <FormPage drawer isOpen={!!form} draft={bulletinDraft} closeDisabled={creating} onClose={() => setForm(null)} title="نشرة جديدة" subtitle="حدد الموعد والمحرر المسؤول والمذيعين" maxWidth="2xl">
        {form && (
          <form onSubmit={submitNew} aria-busy={creating} className="space-y-4">
            <fieldset className="min-w-0 space-y-4" disabled={creating || !!form.pendingId}>
            <fieldset className="p-3 rounded-xl border border-slate-200 space-y-2">
              <legend className="px-1 text-xs font-bold text-slate-700">البداية</legend>
              <div role="radiogroup" className="grid grid-cols-2 gap-2">
                {[
                  { id: 'FORMAT' as const, name: 'من قالب', hint: formats.length ? 'القصص الثابتة والمدد جاهزة' : 'لا قوالب بعد', disabled: !formats.length },
                  { id: 'BLANK' as const, name: 'نشرة فارغة', hint: 'تبني القصص بنفسك', disabled: false },
                ].map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    role="radio"
                    aria-checked={form.start === o.id}
                    disabled={o.disabled}
                    onClick={() => {
                      if (o.id === form.start) return;
                      if (o.id === 'FORMAT') pickFormatForForm(form.formatId || formats[0]?.id);
                      else setForm({ ...form, start: 'BLANK',
                        editorId: form.editorChosen ? form.editorId : defaultEditor,
                        anchors: form.presentersChosen ? form.anchors : '',
                      });
                    }}
                    className={`p-2.5 rounded-xl border text-start disabled:opacity-50 ${form.start === o.id ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white border-slate-200 text-slate-700'}`}
                  >
                    <span className="block text-xs font-bold">{o.name}</span>
                    <span className={`block text-2xs ${form.start === o.id ? 'text-blue-100' : 'text-slate-500'}`}>{o.hint}</span>
                  </button>
                ))}
              </div>
              {form.start === 'FORMAT' && (
                <select aria-label="القالب" required {...fields.props('format', 'اختر قالبًا متاحًا أو ابدأ بنشرة فارغة.')} value={form.formatId} onChange={(e) => pickFormatForForm(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white">
                  {!formats.some(f => f.id === form.formatId) && <option value="">القالب السابق غير متاح</option>}
                  {formats.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name} ({countLabel(f.stories.length, { ...AR.story, zero: 'لا قصص' })})
                    </option>
                  ))}
                </select>
              )}
              {form.start === 'FORMAT' && fields.hint('format')}
            </fieldset>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="bulletin-title" className="block text-xs font-bold text-slate-700">عنوان النشرة</label>
                <input id="bulletin-title" data-autofocus required pattern=".*\S.*" value={form.title}
                  onChange={e => setForm({ ...form, title: e.target.value })}
                  {...fields.props('title', 'أدخل عنوان النشرة.')} placeholder="مثال: نشرة الثامنة"
                  className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm font-bold aria-[invalid=true]:border-red-600" />
                {fields.hint('title')}
              </div>
              <label className="block text-xs font-bold text-slate-700">
                النوع
                <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as BulletinKind })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs bg-white">
                  {bulletinKindsOf(settings).map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="block text-xs font-bold text-slate-700">
                التاريخ
                <GregorianDateField type="date" required {...fields.props('date', 'حدد تاريخ النشرة.')} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs" />
                {fields.hint('date')}
              </label>
              <label className="block text-xs font-bold text-slate-700">
                موعد البث
                <input id="bulletin-time" type="time" required {...fields.props('startTime', 'حدد موعد البث.')} value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs" />
                {fields.hint('startTime')}
              </label>
              <label className="block text-xs font-bold text-slate-700">
                المدة (دقائق)
                <input type="number" min={1} max={360} required {...fields.props('minutes', 'أدخل عددًا صحيحًا من 1 إلى 360 دقيقة.')} value={form.minutes} onChange={(e) => setForm({ ...form, minutes: e.target.value })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs" />
                {fields.hint('minutes')}
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block text-xs font-bold text-slate-700">
                محرر النشرة المسؤول (يعتمد القصص)
                <UserNameSelect id="bulletin-editor" value={form.editorId} onChange={(e) => {
                  setCreationIssue('');
                  setForm({ ...form, editorId: e.target.value, editorChosen: true });
                }} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs bg-white">
                  <option value="">— بدون —</option>
                  {form.editorId && !editors.some(u => u.id === form.editorId) &&
                    <option value={form.editorId} disabled>المحرر المحفوظ غير متاح. اختر محررًا آخر</option>}
                  {editors.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.fullName}
                    </option>
                  ))}
                </UserNameSelect>
                {form.editorId === currentUser.id &&
                  <span className="mt-1 block font-normal text-slate-600">أنت محرر النشرة حاليًا. يمكنك تغيير المسؤول.</span>}
                {form.editorId && form.editorId !== currentUser.id && form.start === 'FORMAT' && !form.editorChosen &&
                  <span className="mt-1 block font-normal text-slate-600">اختيار القالب. تأكّد من المحرر قبل الإنشاء.</span>}
              </label>
              <label className="block text-xs font-bold text-slate-700">
                المذيعون (افصل بفاصلة)
                <ProductionNameField kind="PRESENTER" label="المذيعون (افصل بفاصلة)" multiple value={form.anchors} onChange={anchors => setForm({ ...form, anchors, presentersChosen: true })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs" />
                <span className="mt-1 block font-normal text-slate-600">{!form.anchors.trim()
                  ? 'لم يُحدّد مذيع بعد. يمكنك اختياره لاحقًا.'
                  : form.start === 'FORMAT' && !form.presentersChosen
                    ? 'أسماء من القالب. راجعها قبل إنشاء النشرة.' : ''}</span>
              </label>
            </div>
            <label className="block text-xs font-bold text-slate-700">
              الاستوديو
              <ProductionNameField kind="STUDIO" label="الاستوديو" value={form.studioName} onChange={studioName => setForm({ ...form, studioName })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs" />
            </label>
            </fieldset>
            {creationIssue && <p role="alert" className="text-sm font-semibold text-red-700">{creationIssue}</p>}
            {form.pendingId && <p role="status" className="text-sm text-amber-800">بانتظار تأكيد الحفظ. يمكنك إغلاق النموذج ثم العودة للتحقق دون تكرار النشرة.</p>}
            <div className="flex flex-wrap justify-end gap-2 pt-3 border-t border-slate-100">
              <button type="button" disabled={creating} onClick={() => void bulletinDraft.close(() => setForm(null))} className="min-h-11 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl">
                {bulletinDraft.dirty && !bulletinDraft.error ? 'إغلاق مع الاحتفاظ بالمسودة' : 'إلغاء'}
              </button>
              <button type="submit" disabled={creating} className="px-5 py-2 text-xs font-bold bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-xl">
                {creating ? 'جارٍ الحفظ…' : form.pendingId ? 'تحقق من الحفظ وافتح الرانداون' : 'إنشاء وفتح الرانداون'}
              </button>
            </div>
          </form>
        )}
      </FormPage>

      {/* Format editor */}
      <FormPage isOpen={!!formatDraft} closeDisabled={savingFormat} onClose={() => setFormatDraft(null)} title={formatDraft?.id ? 'تعديل القالب' : 'قالب نشرة جديد'} maxWidth="3xl">
        {formatDraft && (
          <form onSubmit={saveFormat} aria-busy={savingFormat}>
            <fieldset disabled={savingFormat} className="min-w-0 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <label className="sm:col-span-2 block text-xs font-bold text-slate-700">
                اسم القالب *
                <input data-autofocus required value={formatDraft.name} onChange={(e) => setFormatDraft({ ...formatDraft, name: e.target.value })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm font-bold" />
              </label>
              <label className="block text-xs font-bold text-slate-700">
                الموعد
                <input type="time" required value={formatDraft.startTime} onChange={(e) => setFormatDraft({ ...formatDraft, startTime: e.target.value })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs" />
              </label>
              <label className="block text-xs font-bold text-slate-700">
                المدة (دقائق)
                <input type="number" min={1} required value={formatDraft.minutes} onChange={(e) => setFormatDraft({ ...formatDraft, minutes: e.target.value })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs" />
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="block text-xs font-bold text-slate-700">
                النوع
                <select value={formatDraft.kind} onChange={(e) => setFormatDraft({ ...formatDraft, kind: e.target.value as BulletinKind })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs bg-white">
                  {bulletinKindsOf(settings).map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-bold text-slate-700">
                المحرر الافتراضي
                <UserNameSelect value={formatDraft.editorId || ''} onChange={(e) => setFormatDraft({ ...formatDraft, editorId: e.target.value || undefined })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs bg-white">
                  <option value="">— بدون —</option>
                  {editors.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.fullName}
                    </option>
                  ))}
                </UserNameSelect>
              </label>
              <label className="block text-xs font-bold text-slate-700">
                المذيعون
                <ProductionNameField kind="PRESENTER" label="المذيعون" multiple value={formatDraft.anchorsText} onChange={anchorsText => setFormatDraft({ ...formatDraft, anchorsText })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs" />
              </label>
            </div>
            <label className="block text-xs font-bold text-slate-700">الاستوديو<ProductionNameField kind="STUDIO" label="الاستوديو" value={formatDraft.studioName || ''} onChange={studioName => setFormatDraft({ ...formatDraft, studioName })} className="mt-1 w-full min-h-11 px-3 border border-slate-300 rounded-lg bg-white" /></label>
            <ApprovalChainEditor value={formatDraft.approvalSteps} onChange={(approvalSteps) => setFormatDraft({ ...formatDraft, approvalSteps })} editorName={formatDraft.editorName} />
            <fieldset className="p-3 rounded-xl border border-slate-200 space-y-2">
              <legend className="px-1 text-xs font-bold text-slate-700">الجدولة (اختيارية)</legend>
              <p className="mb-2 text-xs text-slate-600">أيام البث ومواعيده بتوقيت المحطة <bdi>{zone}</bdi></p>
              <div className="flex flex-wrap gap-1.5">
                {DAY_NAMES.map((d, i) => {
                  const on = formatDraft.days.includes(i);
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setFormatDraft({ ...formatDraft, days: on ? formatDraft.days.filter((x) => x !== i) : [...formatDraft.days, i].sort() })}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${on ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white border-slate-200 text-slate-600'}`}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
              <label className="flex items-center gap-2 text-xs font-bold text-slate-700">
                <input type="checkbox" checked={formatDraft.autoCreate} disabled={!formatDraft.days.length} onChange={(e) => setFormatDraft({ ...formatDraft, autoCreate: e.target.checked })} />
                إنشاء النشرة تلقائياً في أيامها (وإلا تظهر للديسك لإنشائها بضغطة)
              </label>
            </fieldset>
            <fieldset className="p-3 rounded-xl border border-slate-200 space-y-2">
              <legend className="px-1 text-xs font-bold text-slate-700">القصص الثابتة ({formatDraft.stories.length})</legend>
              <SortableScope
                onDrop={({ id, index }) => {
                  const from = Number(id.slice(3));
                  setFormatDraft({ ...formatDraft, stories: moveInArray(formatDraft.stories, from, index) });
                }}
              >
              <SortableList id="format-stories" className="space-y-2">
              {formatDraft.stories.map((s, i) => (
                <SortableItem key={i} id={`fs-${i}`} container="format-stories" label={s.slug || `قصة ${i + 1}`} className="flex flex-wrap items-center gap-2">
                  {({ handle }) => (
                  <>
                  {handle}
                  <span className="text-2xs font-mono text-slate-500 w-5">{i + 1}</span>
                  <input aria-label={`عنوان القصة ${i + 1}`} value={s.slug} onChange={(e) => setDraftStory(i, { slug: e.target.value })} className="flex-1 min-w-[8rem] px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs" />
                  <select aria-label={`نوع القصة ${i + 1}`} value={s.storyKindId || s.type} onChange={(e) => {
                    const choice = bulletinStoryChoice(e.target.value, settings);
                    if (choice) setDraftStory(i, choice);
                  }} className="px-2 py-1.5 border border-slate-300 rounded-lg text-xs bg-white">
                    {bulletinStoryChoices(settings).map((t) => (
                      <option key={t.id} value={t.id}>
                        {bulletinStoryOptionLabel(t)}
                      </option>
                    ))}
                  </select>
                  {STORY_TYPES.find((t) => t.id === s.type)?.manual && (
                    <input
                      aria-label={`مدة القصة ${i + 1} بالثواني`}
                      type="number"
                      min={0}
                      placeholder="ث"
                      value={s.manualSeconds ?? ''}
                      onChange={(e) => setDraftStory(i, { manualSeconds: e.target.value ? Number(e.target.value) : undefined })}
                      className="w-20 px-2 py-1.5 border border-slate-300 rounded-lg text-xs"
                    />
                  )}
                  <button type="button" onClick={() => setFormatDraft({ ...formatDraft, stories: formatDraft.stories.filter((_, j) => j !== i) })} aria-label="حذف" className="p-1 text-rose-500">
                    <X className="w-3.5 h-3.5" />
                  </button>
                  </>
                  )}
                </SortableItem>
              ))}
              </SortableList>
              </SortableScope>
              <button type="button" onClick={() => setFormatDraft({ ...formatDraft, stories: [...formatDraft.stories, { slug: '', type: 'READER' }] })} className="text-xs font-bold text-blue-700 hover:underline">
                + قصة
              </button>
            </fieldset>
            {formatIssue && <p role="alert" className="text-sm font-bold text-rose-700 dark:text-rose-300">{formatIssue}</p>}
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button type="button" onClick={() => setFormatDraft(null)} className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl">
                إلغاء
              </button>
              <button type="submit" className="px-5 py-2 text-xs font-bold bg-blue-600 text-white rounded-xl">
                {savingFormat ? 'بانتظار تأكيد الحفظ…' : 'حفظ القالب'}
              </button>
            </div>
            </fieldset>
          </form>
        )}
      </FormPage>
    </div>
  );
};
