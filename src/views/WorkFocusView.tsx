import { UserNameSelect } from '../components/common/UserNameSelect';
import { GregorianDateField } from '../components/common/GregorianDateReadback';
import { ArrowRight, CalendarDays, ChevronLeft, FileSpreadsheet, Pencil, Plus, Search, Tags } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from '../components/common/Modal';
import { ApiError, apiFetch } from '../services/http';
import { SkeletonRows } from '../components/common/SkeletonRows';
import { apiService } from '../services/api';
import { RbacService } from '../services/rbacService';
import { arabicDate, localDateString } from '../shared/dates';
import { statusLabel } from '../shared/labels';
import { matchesQuery } from '../shared/search';
import { WORK_FOCUS_RECORD_KINDS, WORK_FOCUS_RECORD_LABELS, WORK_FOCUS_STAGE_LABELS, workFocusStage, workFocusLinkTotals, type WorkFocus, type WorkFocusDetail, type WorkFocusDraft, type WorkFocusLink, type WorkFocusList } from '../shared/workFocus';
import { ArchiveAttachments } from '../components/archive/MediaArchive';
import { WorkFocusCategories } from '../components/workFocus/WorkFocusCategories';
import { WorkFocusForm } from '../components/workFocus/WorkFocusForm';
import { authClient } from '../services/authClient';
import { dataStore } from '../services/dataStore';
import { summarizeProductionEvidence, type ProductionFocusInsights } from '../shared/productionEvidence';
import { RelatedProductionPanel } from '../components/common/RelatedProductionPanel';

const endpoint = '/api/v1/work-focus';
const location = (id?: string) => id ? '/work-focus/' + encodeURIComponent(id) : '/work-focus';
const field = 'min-h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-slate-900';
const button = 'inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-2 text-sm font-bold text-white hover:bg-blue-800';
const panel = 'min-w-0 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5';
const stateNames = { OPEN: 'مفتوح', CLOSED: 'مغلق', ARCHIVED: 'مؤرشف' };
const buckets = { daily: 'اليومية', ongoing: 'الجارية', archive: 'الأرشيف' };
const groups = { kind: 'حسب النوع', date: 'حسب التاريخ', department: 'حسب القسم', station: 'حسب المحطة', stage: 'لوحة مراحل العمل', timeline: 'المواعيد والتسليمات' };
type Bucket = keyof typeof buckets;
type Group = keyof typeof groups;
type Navigate = (path: string) => void;

function localLink(link: WorkFocusLink) {
  if (link.path && /^\/(?:tasks|cards|work-log(?:-reports)?|news|bulletins|programs|episodes)\/[^/\\]/.test(link.path)) return link.path;
  const screen = {
    tasks: 'tasks', productionCards: 'cards', workLogEntries: 'work-log',
    news: 'news', bulletinStories: '', bulletins: 'bulletins', programs: 'programs', episodes: 'episodes',
  }[link.kind];
  return screen ? '/' + screen + '/' + encodeURIComponent(link.recordId) : '/bulletins';
}

function InternalLink({ path, navigate, className, children }: { path: string; navigate: Navigate; className?: string; children: ReactNode }) {
  return <a href={path} className={className} onClick={event => {
    if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      navigate(path);
    }
  }}>{children}</a>;
}

function names(ids: string[], options: WorkFocusList['stations']) {
  const visible = options.filter(option => ids.includes(option.id)).map(option => option.name);
  return visible.length ? visible.join('، ') : '—';
}

function bucketOf(item: WorkFocus, today: string): Bucket {
  if (item.state !== 'OPEN') return 'archive';
  return item.startsOn === today && item.endsOn === today ? 'daily' : 'ongoing';
}

function errorText(error: unknown) {
  if (!(error instanceof Error) || error instanceof TypeError) return 'تعذّر الاتصال. حاول مجددًا.';
  return error.message;
}

function useFocusRead<T>(url: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setError('');
    apiFetch<T>(url, { cache: 'no-store', signal: request.signal }).then(value => {
      if (!request.signal.aborted) setData(value);
    }).catch(reason => {
      if (request.signal.aborted) return;
      if (reason instanceof ApiError && (reason.status === 403 || reason.status === 404)) setData(undefined);
      setError(errorText(reason));
    });
    return () => request.abort();
  }, [url, refresh]);
  return { data, error, reload: () => setRefresh(value => value + 1) };
}

function FocusMetadata({ item, catalog }: { item: WorkFocus; catalog: WorkFocusList }) {
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-600">
    <span className="inline-flex items-center gap-1.5"><CalendarDays size={16} aria-hidden="true" />
      {arabicDate(item.startsOn)}{item.startsOn !== item.endsOn && ' – ' + arabicDate(item.endsOn)}
    </span>
    {item.category && <span className="rounded-md bg-slate-100 px-2 py-1 font-semibold text-slate-800">
      {item.category.name}{item.category.archived ? ' · مؤرشف' : ''}
    </span>}
    <span>المحطة {names(item.stationIds, catalog.stations)}</span>
    <span>القسم {names(item.departmentIds, catalog.departments)}</span>
    <span className={item.priority === 'URGENT' ? 'font-bold text-rose-800' : ''}>{item.priority === 'URGENT' ? 'عاجل' : 'أولوية عادية'}</span>
  </div>;
}

type ViewProps = { focusId?: string | null; onNavigate: Navigate; canCreateTask?: boolean; canCreateCard?: boolean };

export function WorkFocusView({ focusId, onNavigate, canCreateTask, canCreateCard }: ViewProps) {
  const catalog = useFocusRead<WorkFocusList>(endpoint);
  return <section data-midone-daily="focus" dir="rtl" aria-labelledby="work-focus-title" className="mx-auto min-w-0 max-w-6xl space-y-4">
    <header className="workspace-heading flex flex-wrap items-start justify-between gap-3">
      <div className="space-y-1">
        <h1 id="work-focus-title" className="text-2xl font-bold text-slate-900">المحددات</h1>
        {!focusId && <p className="text-xs text-slate-600">توجيهات التحرير والإنتاج اليومية والمرحلية المعتمدة للأقسام.</p>}
      </div>
      {focusId && <InternalLink path={location()} navigate={onNavigate} className={button}><ArrowRight size={16} aria-hidden="true" />كل المحددات</InternalLink>}
    </header>
    {catalog.error && <div className="flex flex-wrap items-center gap-3"><p role="alert">{catalog.error}</p>
      <button className={button} type="button" onClick={catalog.reload}>إعادة تحميل المحددات</button></div>}
    {!catalog.data && !catalog.error && <SkeletonRows showLabel label="جارٍ تحميل المحددات…" />}
    {catalog.data && (focusId === 'categories' ? catalog.data.canManageCategories
      ? <WorkFocusCategories catalog={catalog.data} reload={catalog.reload} />
      : <p role="status">إدارة التصنيفات متاحة لمن يدير المحددات ضمن المحطة أو القسم.</p>
      : focusId ? <FocusDetail key={focusId} focusId={focusId} catalog={catalog.data} reloadCatalog={catalog.reload} navigate={onNavigate} canCreateTask={canCreateTask} canCreateCard={canCreateCard} />
      : <FocusList catalog={catalog.data} reload={catalog.reload} navigate={onNavigate} />)}
  </section>;
}

function FocusList({ catalog, reload, navigate }: { catalog: WorkFocusList; reload: () => void; navigate: Navigate }) {
  const [bucket, setBucket] = useState<Bucket>('daily');
  const [query, setQuery] = useState('');
  const [station, setStation] = useState('');
  const [department, setDepartment] = useState('');
  const [category, setCategory] = useState('');
  const byId = new Map(catalog.items.map(item => [item.id, item]));
  const parentIds = new Set(catalog.items.map(item => item.parentId).filter(Boolean));
  const [isCreating, setIsCreating] = useState(false);
  const today = localDateString();
  const matches = catalog.items.filter(item => (!station || item.stationIds.includes(station))
    && (!department || item.departmentIds.includes(department))
    && (!category || (category === 'uncategorized' ? !item.categoryId : item.categoryId === category))
    && matchesQuery(query, item.title, item.description, item.expectedOutcome, item.category?.name, byId.get(item.parentId ?? '')?.title));
  const groups: Record<Bucket, WorkFocus[]> = { daily: [], ongoing: [], archive: [] };
  for (const item of matches) groups[bucketOf(item, today)].push(item);
  const visible = groups[bucket]
    .sort((a, b) => Number(b.priority === 'URGENT') - Number(a.priority === 'URGENT') || a.endsOn.localeCompare(b.endsOn) || a.title.localeCompare(b.title, 'ar'));
  if (isCreating && catalog.canManage) return <section aria-label="محدد جديد" className={panel}>
    <h2 className="mb-2 text-lg font-bold">محدد جديد</h2>
    <p className="mb-4 text-sm text-slate-600">يمكنك أرشفة المحدد بعد انتهاء العمل عليه. تبقى روابطه بالسجلات محفوظة.</p>
    <WorkFocusForm catalog={catalog} onCancel={() => setIsCreating(false)} onSave={async draft => {
      const saved = await apiFetch<WorkFocus>(endpoint, { method: 'POST', json: draft });
      reload();
      navigate(location(saved.id));
    }} />
  </section>;
  return <>
    <div className="midone-toolbar rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="حالة المحددات" className="midone-work-tabs flex w-full flex-wrap items-center gap-1 rounded-2xl sm:w-auto border border-slate-200/80 bg-slate-100/80 p-1">
          {(Object.keys(buckets) as Bucket[]).map(key => <button key={key} type="button" aria-pressed={bucket === key}
            className={`inline-flex flex-1 items-center justify-center gap-1 min-h-11 lg:pointer-fine:min-h-9 rounded-xl px-1 sm:px-3 text-xs font-bold transition-colors ${bucket === key ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-600 hover:bg-white hover:text-slate-900'}`} onClick={() => setBucket(key)}>
            {buckets[key]}<span aria-hidden="true" className="text-2xs tabular-nums">({groups[key].length})</span>
          </button>)}
        </div>
        <div className="flex flex-wrap gap-2">
          {catalog.canManageCategories && <InternalLink path={location('categories')} navigate={navigate} className={button}><Tags size={16} aria-hidden="true" />إدارة التصنيفات</InternalLink>}
          {catalog.canManage && <button type="button" className={primary} onClick={() => setIsCreating(true)}><Plus size={18} aria-hidden="true" />محدد جديد</button>}
        </div>
      </div>
      <div className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-[minmax(0,1.5fr)_repeat(3,minmax(0,1fr))]">
        <label className="col-span-2 grid min-w-0 gap-1 text-xs font-semibold text-slate-700 sm:col-span-1">
          <span>البحث في المحددات</span>
          <span className="relative">
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" aria-hidden="true" />
            <input type="search" className={field + ' ps-9'} value={query} placeholder="العنوان أو الوصف أو التصنيف" onChange={event => setQuery(event.target.value)} />
          </span>
        </label>
        <SelectScope label="المحطة" choices={catalog.stations} value={station} onChange={setStation} />
        <SelectScope label="القسم" choices={catalog.departments} value={department} onChange={setDepartment} />
        <SelectScope label="التصنيف" choices={[
          { id: 'uncategorized', name: 'بدون تصنيف' },
          ...(catalog.categories ?? []).map(item => ({ id: item.id, name: item.name + (item.archived ? ' · مؤرشف' : '') })),
        ]} value={category} onChange={setCategory} />
      </div>
    </div>
    {(query || station || department || category) && <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-600">
      <span role="status">{visible.length} نتائج</span>
      <button className={button} onClick={() => { setQuery(''); setStation(''); setDepartment(''); setCategory(''); }}>مسح عوامل التصفية</button>
    </div>}
    {visible.length ? <ul className="midone-focus-list space-y-2.5" aria-label={buckets[bucket]}>
      {visible.map(item => <li key={item.id} className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs transition-colors hover:border-slate-300">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <InternalLink path={location(item.id)} navigate={navigate} className="inline-flex min-h-11 min-w-0 items-center gap-1.5 text-base font-bold text-slate-900 hover:text-blue-700">
            <span className="wrap-anywhere">{item.title}</span><ChevronLeft size={16} className="shrink-0 text-blue-600" aria-hidden="true" />
          </InternalLink>
          <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-semibold text-slate-700">{stateNames[item.state]}</span>
        </div>
        {item.expectedOutcome && <p className="mb-2 break-words text-sm leading-relaxed text-slate-700">{item.expectedOutcome}</p>}
        <FocusMetadata item={item} catalog={catalog} />
        {item.parentId && byId.has(item.parentId) && <InternalLink path={location(item.parentId)} navigate={navigate} className="mt-2 inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-blue-800 hover:underline">
          الموضوع الرئيسي · {byId.get(item.parentId)?.title}
        </InternalLink>}
        {parentIds.has(item.id) && <p className="mt-2 text-xs font-bold text-slate-600">موضوع رئيسي</p>}
      </li>)}
    </ul> : <p className="rounded-2xl border border-dashed border-slate-300/80 bg-white p-8 text-center text-sm font-semibold text-slate-600 shadow-2xs">لا توجد محددات مطابقة.</p>}
  </>;
}

function SelectScope({ label, choices, value, onChange }: { label: string; choices: WorkFocusList['stations']; value: string; onChange: (value: string) => void }) {
  return <label className="grid min-w-0 gap-1 text-xs font-semibold text-slate-700 max-sm:last:col-span-2"><span>{label}</span><select className={field} value={value} onChange={event => onChange(event.target.value)}>
    <option value="">الكل</option>
    {choices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
  </select></label>;
}

type DetailProps = Omit<ViewProps, 'onNavigate' | 'focusId'> & { focusId: string; catalog: WorkFocusList; reloadCatalog: () => void; navigate: Navigate };

function FocusDetail({ focusId, catalog, reloadCatalog, navigate, canCreateTask, canCreateCard }: DetailProps) {
  const url = endpoint + '/' + encodeURIComponent(focusId);
  const detail = useFocusRead<WorkFocusDetail>(url);
  const [localFocus, setLocalFocus] = useState<WorkFocus>();
  const [followUp, setFollowUp] = useState('');
  const [closureReason, setClosureReason] = useState('');
  const [editing, setEditing] = useState(false);
  const [addingBranch, setAddingBranch] = useState(false);
  const [error, setError] = useState('');
  const [needsReload, setNeedsReload] = useState(false);
  const [receipt, setReceipt] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'CLOSED' | 'ARCHIVED'>();
  if (!detail.data) return detail.error ? <div className={panel}><p role="alert">{detail.error}</p><button type="button" className={button} onClick={detail.reload}>إعادة تحميل المحدد</button></div> : <p role="status">جارٍ تحميل المحدد…</p>;
  const responseFocus = detail.data.focus;
  const item = localFocus && localFocus.revision > responseFocus.revision ? localFocus : responseFocus;
  const canManage = item.canManage && item.state !== 'ARCHIVED' && !detail.error;
  const hasOpenManagement = canManage && item.state === 'OPEN';
  const topic = detail.data.topic;
  const openChildren = topic?.children.filter(child => child.state === 'OPEN') ?? [];
  const overdue = detail.data.unresolvedOverdue ?? (topic?.totals ?? detail.data.totals).overdue;
  const staff = apiService.getUsers().filter(user => !user.deletedAt && user.isActive !== false && (!item.stationIds.length || item.stationIds.includes(user.stationId || '')));
  const today = localDateString();
  const canCreateLinked = hasOpenManagement && today >= item.startsOn && today <= item.endsOn;
  const responsible = followUp || item.followUpId;
  const missingException = confirm === 'CLOSED' && overdue > 0 &&
    (!closureReason.trim() || !responsible || !staff.some(user => user.id === responsible));
  function closePrompt() {
    if (busy) return;
    setConfirm(undefined);
    setClosureReason('');
    setFollowUp('');
    setError('');
    if (needsReload) {
      setNeedsReload(false);
      detail.reload();
      reloadCatalog();
    }
  }
  async function update(draft: Partial<WorkFocus>) {
    const saved = await apiFetch<WorkFocus>(url, { method: 'PATCH', json: { ...draft, revision: item.revision } });
    setLocalFocus({ ...saved, canManage: saved.canManage ?? item.canManage });
    setEditing(false);
    setConfirm(undefined);
    setReceipt(draft.state === 'ARCHIVED' ? 'تمت أرشفة المحدد. بقيت روابط السجلات محفوظة.' :
      draft.state === 'CLOSED' ? 'تم إغلاق المحدد. ستجده في الأرشيف.' : '');
    setError('');
    detail.reload();
    reloadCatalog();
  }
  return <>
    <section aria-labelledby="focus-detail-title" className={panel + ' space-y-3'}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0"><p className="text-sm text-slate-600">{stateNames[item.state]}</p>
          <h2 id="focus-detail-title" className="break-words text-xl font-bold text-slate-900">{item.title}</h2></div>
        <div className="flex flex-wrap gap-2">
          {hasOpenManagement && !editing && <button type="button" className={button} onClick={() => { setEditing(true); setConfirm(undefined); }}><Pencil size={15} aria-hidden="true" />تعديل المحدد</button>}
          {hasOpenManagement && !editing && <button type="button" aria-haspopup="dialog" className={button} onClick={() => setConfirm('CLOSED')}>إغلاق المحدد</button>}
          {canManage && !editing && <button type="button" aria-haspopup="dialog" className={button} onClick={() => setConfirm('ARCHIVED')}>أرشفة المحدد</button>}
        </div>
      </div>
      {receipt && <p role="status" className="text-sm font-semibold text-emerald-800">{receipt}</p>}
      <FocusMetadata item={item} catalog={catalog} />
      <p className="text-sm">مسؤول المتابعة · {staff.find(user => user.id === (item.followUpId || item.ownerId))?.fullName || 'غير متاح'}</p>
      {item.closureReason && <p className="break-words text-sm">سبب استثناء الإغلاق · {item.closureReason}</p>}
      {item.description && <p className="whitespace-pre-wrap break-words text-slate-700">{item.description}</p>}
      {item.expectedOutcome && <dl><dt className="text-sm font-bold">النتيجة المتوقعة</dt><dd className="whitespace-pre-wrap break-words text-slate-700">{item.expectedOutcome}</dd></dl>}
      {detail.error && <p role="alert">{detail.error}</p>}
      {detail.error && <button type="button" className={button} onClick={detail.reload}>إعادة تحميل المحدد</button>}
      {canCreateLinked && (canCreateTask || canCreateCard) && <div className="flex flex-wrap gap-2">
        {canCreateTask && <InternalLink path={'/tasks/' + encodeURIComponent('create-focus:' + item.id)} navigate={navigate} className={button}><Plus size={16} aria-hidden="true" />إنشاء مهمة مرتبطة</InternalLink>}
        {canCreateCard && <InternalLink path={'/cards/' + encodeURIComponent('create-focus:' + item.id)} navigate={navigate} className={button}><Plus size={16} aria-hidden="true" />إنشاء تكليف مرتبط</InternalLink>}
      </div>}
      {confirm && canManage && createPortal(<Modal isOpen onClose={closePrompt} maxWidth="md" mobileSheet
        title={confirm === 'CLOSED' ? 'تأكيد إغلاق المحدد' : 'تأكيد أرشفة المحدد'} subtitle={item.title}>
        <div className="grid gap-3 text-start text-sm text-slate-800" dir="rtl">
        <p>{confirm === 'CLOSED' ? 'سيتوقف ربط أعمال جديدة بهذا المحدد، ويمكنك أرشفته لاحقًا.' :
          'سيبقى المحدد في الأرشيف للقراءة مع جميع روابطه. لن تتمكن من تعديله بعد الأرشفة.'}</p>
        {openChildren.length > 0 ? <div className="grid gap-2">
          <p role="alert" className="font-semibold">أغلق الفروع المفتوحة أولًا ثم عُد إلى هذا الموضوع.</p>
          <ul className="max-h-40 overflow-y-auto">{openChildren.map(child => <li key={child.id}>
            <InternalLink path={location(child.id)} navigate={navigate}
              className="inline-flex min-h-11 items-center wrap-anywhere font-bold text-blue-700 underline">{child.title}</InternalLink>
          </li>)}</ul>
        </div> : confirm === 'CLOSED' && <div className="grid gap-2">
          <p>{topic?.children.length || 0} فروع · {(topic?.totals ?? detail.data.totals).linked} روابط · {overdue} متأخرة دون استثناء موثّق</p>
          <span><UserNameSelect caption={<>مسؤول المتابعة{overdue ? ' (مطلوب)' : ' (اختياري)'}</>} className={field} disabled={busy} required={overdue > 0} value={responsible || ''} onChange={e => setFollowUp(e.target.value)}>
            <option value="">اختر مسؤولًا</option>
            {staff.map(user => <option key={user.id} value={user.id}>{user.fullName}</option>)}
          </UserNameSelect></span>
          {overdue > 0 && <label>سبب الإغلاق رغم التأخير<textarea className={field} disabled={busy} required maxLength={1000} value={closureReason} onChange={e => setClosureReason(e.target.value)} /></label>}
          {missingException && <p role="status" className="text-amber-900">اختر مسؤول المتابعة واكتب سبب الإغلاق قبل التأكيد.</p>}
        </div>}
        {error && <p role="alert" className="font-semibold text-rose-700">{error}</p>}
        <div className="flex flex-wrap gap-2">
          {needsReload || openChildren.length > 0 ?
            <button type="button" className={primary} onClick={() => { closePrompt(); if (!needsReload) detail.reload(); }}>إعادة تحميل المحدد</button> :
          <button type="button" disabled={busy || missingException} className={primary + ' disabled:opacity-50'} onClick={async () => {
            setBusy(true);
            setError('');
            try { await update({ state: confirm, ...(confirm === 'CLOSED' && {
              followUpId: followUp || (overdue ? item.followUpId : undefined), closureReason: overdue ? closureReason.trim() : undefined,
            }) }); }
            catch (reason) {
              setError(errorText(reason));
              setNeedsReload(reason instanceof ApiError && [403, 404, 409, 422].includes(reason.status));
            }
            finally { setBusy(false); }
          }}>{busy ? 'جارٍ الحفظ…' : confirm === 'CLOSED' ? 'تأكيد الإغلاق' : 'تأكيد الأرشفة'}</button>}
          <button type="button" disabled={busy} className={button} onClick={closePrompt}>إلغاء</button>
        </div>
        </div>
      </Modal>, document.body)}
      {editing && hasOpenManagement && <div className="border-t border-slate-200 pt-4">
        <WorkFocusForm catalog={catalog} focusId={item.id} initial={draftOf(item)} onSave={update} onReload={detail.reload} onCancel={() => setEditing(false)} />
      </div>}
    </section>
    {(topic?.parent || !!topic?.children.length || (hasOpenManagement && !item.parentId)) &&
      <section aria-labelledby="focus-topic-title" className={panel + ' space-y-3'}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="focus-topic-title" className="font-bold">{topic?.parent ? 'الموضوع الرئيسي' : 'المحددات الفرعية'}</h2>
          {hasOpenManagement && !item.parentId && !addingBranch && <button type="button" className={button}
            onClick={() => setAddingBranch(true)}><Plus size={16} aria-hidden="true" />إضافة محدد فرعي</button>}
        </div>
        {topic?.parent && <InternalLink path={location(topic.parent.id)} navigate={navigate}
          className={button}>{topic.parent.title}</InternalLink>}
        {addingBranch && <WorkFocusForm catalog={catalog}
          initial={{ ...draftOf(item), title: '', description: '', expectedOutcome: '', parentId: item.id }}
          onCancel={() => setAddingBranch(false)} onSave={async draft => {
            const saved = await apiFetch<WorkFocus>(endpoint, { method: 'POST', json: draft });
            reloadCatalog();
            navigate(location(saved.id));
          }} />}
        {!!topic?.children.length && <div className="space-y-2">
          <p className="text-sm text-slate-700">تقدم الموضوع · {topic.totals.completed} من {topic.totals.linked} سجل مرتبط منجز</p>
          <ul aria-label="فروع الموضوع" className="divide-y divide-slate-200">{topic.children.map(child => <li key={child.id}
            className="flex flex-wrap items-center justify-between gap-2">
            <InternalLink path={location(child.id)} navigate={navigate} className="inline-flex min-h-11 min-w-0 items-center wrap-anywhere font-semibold text-blue-800 hover:underline">{child.title}</InternalLink>
            <span className="text-sm text-slate-700">{stateNames[child.state]}</span>
            {child.closureReason && <span className="text-sm text-amber-800">استثناء موثّق · {child.closureReason}</span>}
            {child.totals && <span className="text-xs">{child.totals.linked} روابط · {child.totals.overdue} متأخرة · {staff.find(user => user.id === (child.followUpId || child.ownerId))?.fullName || 'غير متاح'}</span>}
          </li>)}</ul>
        </div>}
        {!topic?.parent && !topic?.children.length && !addingBranch && <p className="text-sm text-slate-600">أضف فرعًا جديدًا، أو اختر هذا الموضوع عند تعديل محدد قائم.</p>}
      </section>}
    <ArchiveAttachments key={'focus-archive:' + item.id} type="workFocus" recordId={item.id} />
    <FocusReport key={item.id} detail={detail.data} catalog={catalog} item={item} navigate={navigate} />
  </>;
}

function draftOf(item: WorkFocus): WorkFocusDraft {
  return { title: item.title, description: item.description, expectedOutcome: item.expectedOutcome, categoryId: item.categoryId, parentId: item.parentId,
    stationIds: item.stationIds, departmentIds: item.departmentIds, startsOn: item.startsOn, endsOn: item.endsOn, priority: item.priority, state: item.state };
}

function rowDate(link: WorkFocusLink) {
  const value = link.date || link.dueAt;
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : localDateString(date);
}

function scopeName(id: string | undefined, choices: WorkFocusList['stations']) {
  return choices.find(item => item.id === id)?.name ?? 'غير محدد';
}

function recordStatus(link: WorkFocusLink) {
  const kind = { tasks: 'task', news: 'news', episodes: 'episode', programs: 'program' } as const;
  return statusLabel(link.status, kind[link.kind as keyof typeof kind]);
}

const subscribeFocusAuthority=(notify:()=>void)=>dataStore.subscribe(()=>notify());
function FocusReport({ detail, catalog, item, navigate }: { detail: WorkFocusDetail; catalog: WorkFocusList; item: WorkFocus; navigate: Navigate }) {
  const [group, setGroup] = useState<Group>('kind');
  const [kind, setKind] = useState('');
  const [query, setQuery] = useState('');
  const [station, setStation] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [related, setRelated] = useState<string>();
  const [showInsights,setShowInsights]=useState(false);
  const [insights,setInsights]=useState<{scope:string;data:ProductionFocusInsights}>();
  const [insightError,setInsightError]=useState('');
  const [refreshInsights,setRefreshInsights]=useState(0);
  const actor=authClient.getSession()?.user.id;
  const authority=useSyncExternalStore(subscribeFocusAuthority,()=>actor?dataStore.foregroundScope(actor):null,()=>null);
  const [owner,setOwner]=useState('');
  const [role,setRole]=useState('');
  const [department,setDepartment]=useState('');
  const [blockers,setBlockers]=useState(false);
  const [withOutputs,setWithOutputs]=useState(false);
  const current=showInsights && authority && item.canManage && insights?.scope===authority ? insights.data : undefined;
  useEffect(()=>{
    setInsights(undefined);setInsightError('');
    if(!showInsights||!authority||!actor||!item.canManage) return;
    const abort=new AbortController();
    apiFetch<ProductionFocusInsights>(endpoint+'/'+encodeURIComponent(item.id)+'/production-insights',{cache:'no-store',signal:abort.signal})
      .then(data=>{if(!abort.signal.aborted&&authClient.getSession()?.user.id===actor&&dataStore.foregroundScope(actor)===authority)setInsights({scope:authority,data});})
      .catch(error=>{if(!abort.signal.aborted)setInsightError(errorText(error));});
    return ()=>abort.abort();
  },[showInsights,authority,actor,item.id,item.revision,item.canManage,refreshInsights,detail]);
  const insightMap=new Map(current?.items.map(row=>[row.key,row]));
  const people=new Map(current?.items.flatMap(row=>row.owner?[[row.owner.id,row.owner] as const]:[]));
  const invalidDates = !!(from && to && from > to);
  const matching = detail.links.filter(link => {
    const date = rowDate(link);
    const info=insightMap.get(link.kind+':'+link.recordId);
    if(current && ((owner && info?.owner?.id!==owner)||(role&&info?.owner?.role!==role)||(blockers&&!info?.blocked)||(withOutputs&&!info?.deliverables)))return false;
    if(department&&link.departmentId!==department)return false;
    return !invalidDates && (!kind || link.kind === kind) && (!station || link.stationId === station) &&
      matchesQuery(query, link.title) && (!(from || to) || !!date && (!from || date >= from) && (!to || date <= to));
  });
  const totals = workFocusLinkTotals(matching, localDateString());
  const metrics=summarizeProductionEvidence(matching.filter(link=>link.kind==='tasks').map(link=>insightMap.get(link.kind+':'+link.recordId)?.evidence??{}));
  const demand=(kind:string)=>matching.filter(link=>link.kind===kind).reduce((sum,link)=>{
    const next=insightMap.get(link.kind+':'+link.recordId)?.demand;
    return next?{known:sum.known+next.known,unknown:sum.unknown+next.unknown,minutes:sum.minutes+next.minutes}:sum;
  },{known:0,unknown:0,minutes:0});
  const exportBlocked = matching.some(link => link.kind === 'workLogEntries') &&
    (detail.canExportWorkLog !== true || !RbacService.hasPermission(apiService.getCurrentUser(), 'workLog.export'));
  const { linked, completed, approved, overdue } = totals;
  const progress = linked > 0 ? Math.min(100, Math.round(completed / linked * 100)) : 0;
  const groupKey = (link: WorkFocusLink): string => {
    if (group === 'kind') return WORK_FOCUS_RECORD_LABELS[link.kind];
    if (group === 'stage') return WORK_FOCUS_STAGE_LABELS[workFocusStage(link)];
    if (group === 'date') return rowDate(link) || 'بدون تاريخ';
    if (group === 'timeline') return link.dueAt?.slice(0,10) || rowDate(link) || 'غير مؤرخ';
    if (group === 'station') return scopeName(link.stationId, catalog.stations);
    return scopeName(link.departmentId, catalog.departments);
  };
  const rowsByGroup = new Map<string, WorkFocusLink[]>();
  for (const link of matching) {
    const label = groupKey(link);
    const rows = rowsByGroup.get(label);
    if (rows) rows.push(link);
    else rowsByGroup.set(label, [link]);
  }
  const kinds = WORK_FOCUS_RECORD_KINDS.filter(recordKind => detail.links.some(link => link.kind === recordKind));
  return <section aria-labelledby="focus-report-title" className={panel + ' space-y-4' + (exportBlocked ? ' no-print' : '')}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h2 id="focus-report-title" className="text-lg font-bold">التقدم والسجلات المرتبطة</h2>
        <p className="text-sm text-slate-600">تتبع المؤشرات وملف Excel المحطة والنوع والتواريخ المختارة.</p></div>
      <button type="button" disabled={exporting || invalidDates || exportBlocked} className={button} onClick={async () => {
        setExporting(true);
        setExportError('');
        try {
          const { exportWorkFocus } = await import('../services/workFocusExport');
          await exportWorkFocus(item, totals, matching.map(link => [
            WORK_FOCUS_RECORD_LABELS[link.kind], link.title, recordStatus(link), rowDate(link),
            scopeName(link.departmentId, catalog.departments), scopeName(link.stationId, catalog.stations),
          ]));
        } catch { setExportError('تعذّر تنزيل تقرير المحدد. حاول مجددًا.'); }
        finally { setExporting(false); }
      }}><FileSpreadsheet size={16} aria-hidden="true" />{exporting ? 'جارٍ إعداد التقرير…' : 'تنزيل تقرير XLSX'}</button>
    </div>
    {exportBlocked && <p role="status" className="text-sm text-amber-800">
      لا تملك صلاحية تصدير سجل العمل. يمكنك تنزيل التقرير بعد تصفية النتائج لاستبعاد الإنجازات.
    </p>}
    {exportError && <p role="alert">{exportError}</p>}
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {Object.entries({ 'المرتبطة': linked, 'المكتملة': completed, 'المعتمدة': approved, 'المتأخرة': overdue }).map(([label, value]) =>
        <div key={label} className="rounded-xl bg-slate-50 p-3"><dt className="text-sm text-slate-600">{label}</dt><dd className="text-xl font-bold">{value}</dd></div>)}
    </dl>
    <div>
      <div className="mb-1 flex justify-between text-sm text-slate-700"><span>نسبة الاكتمال</span><bdi>{progress}%</bdi></div>
      <progress aria-label="نسبة الاكتمال" className="block h-2 w-full accent-blue-700" value={progress} max={100} />
    </div>
    <div className="grid gap-3 sm:grid-cols-3">
      <label className="space-y-1 text-sm"><span>البحث في السجلات</span><input className={field} type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <label className="space-y-1 text-sm"><span>نوع السجل</span><select className={field} value={kind} onChange={event => setKind(event.target.value)}>
        <option value="">الكل</option>{kinds.map(key => <option value={key} key={key}>{WORK_FOCUS_RECORD_LABELS[key]}</option>)}
      </select></label>
      <label className="space-y-1 text-sm"><span>تجميع السجلات</span><select className={field} value={group} onChange={event => setGroup(event.target.value as Group)}>
        {(Object.keys(groups) as Group[]).map(key => <option value={key} key={key}>{groups[key]}</option>)}
      </select></label>
    </div>
    <div className="grid gap-3 sm:grid-cols-3">
      <label className="space-y-1 text-sm"><span>محطة السجل</span><select className={field} value={station} onChange={event => setStation(event.target.value)}>
        <option value="">كل المحطات المتاحة</option>{catalog.stations.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
      </select></label>
      <label className="space-y-1 text-sm"><span>من تاريخ السجل</span><GregorianDateField className={field} type="date" value={from} onChange={event => setFrom(event.target.value)} /></label>
      <label className="space-y-1 text-sm"><span>إلى تاريخ السجل</span><GregorianDateField className={field} type="date" value={to} onChange={event => setTo(event.target.value)} /></label>
    </div>
    <label className="space-y-1 text-sm"><span>قسم السجل</span><select className={field} value={department} onChange={e=>setDepartment(e.target.value)}>
      <option value="">كل الأقسام المتاحة</option>{catalog.departments.map(team=><option key={team.id} value={team.id}>{team.name}</option>)}
    </select></label>
    {item.canManage && <div className="space-y-3 rounded-xl border border-slate-200 px-3 py-2">
      <button type="button" className={button} aria-expanded={showInsights} onClick={()=>{setShowInsights(v=>!v);setOwner('');setRole('');setBlockers(false);setWithOutputs(false);}}>مؤشرات الإنتاج ومراحل التنفيذ</button>
      {showInsights && <>
        {!current && <p role={insightError?'alert':'status'} className="text-sm text-slate-600">{insightError||(!authority?'اتصل بالخادم لعرض المؤشرات.':'جارٍ جلب أدلة العمل…')}</p>}
        <button type="button" className={button} onClick={()=>setRefreshInsights(v=>v+1)}>تحديث المؤشرات</button>
        {current && <>
          <p className="text-xs text-slate-600">{current.complete?'السجلات المتاحة':'عينة محدودة؛ النتائج ليست إجماليات كاملة'} · {current.items.length} سجل. مدة العمل ليست حضوراً ولا جودةً.</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-sm">المسؤول<select className={field} value={owner} onChange={e=>setOwner(e.target.value)}><option value="">الكل</option>{[...people.values()].map(person=><option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
            <label className="text-sm">نوع دور المسؤول<select className={field} value={role} onChange={e=>setRole(e.target.value)}><option value="">الكل</option>{[...new Set([...people.values()].flatMap(person=>person.role?[person.role]:[]))].map(value=><option key={value}>{value}</option>)}</select></label>
            <label className="text-sm"><input type="checkbox" checked={blockers} onChange={e=>setBlockers(e.target.checked)}/> المتوقفة فقط</label>
            <label className="text-sm"><input type="checkbox" checked={withOutputs} onChange={e=>setWithOutputs(e.target.checked)}/> لها مخرجات مسجلة</label>
          </div>
          <h3 className="font-bold text-sm">قياسات المهام من التاريخ المسجل</h3>
          <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 text-sm">
            {([['الدورة الكاملة',metrics.turnaround],['الانتظار قبل العمل',metrics.queue],['انتظار المراجعة',metrics.review],['وقت التوقف',metrics.blocked]] as const).map(([name,m])=><div key={name} className="rounded-lg bg-slate-50 p-2"><dt>{name}</dt><dd className="font-bold">{m.median===null?'غير متاح':m.median+' د · P95 '+m.p95+' د'}</dd><dd className="text-xs">عينة {m.count} من {metrics.records}</dd></div>)}
            <div className="rounded-lg bg-slate-50 p-2"><dt>الإيقاع والموعد</dt><dd>متأخرة {metrics.deadlines.late} من {metrics.deadlines.known} موعد معلوم</dd><dd>الإرجاع {metrics.rework.count} · عينة {metrics.rework.known}</dd><dd>قبول من أول مراجعة {metrics.firstReview.accepted} من {metrics.firstReview.eligible}</dd></div>
            <div className="rounded-lg bg-slate-50 p-2"><dt>المخطط والوقت المسجل</dt><dd>{metrics.effort.paired?metrics.effort.planned+' / '+metrics.effort.actual+' دقيقة':'غير متاح'}</dd><dd>عينة مزدوجة {metrics.effort.paired}</dd></div>
          </dl>
          <h3 className="font-bold text-sm">الطلب التقديري المتبقي (لا يجمع بين المهام وخطوات التكليف)</h3>
          <dl className="grid gap-2 sm:grid-cols-2 text-sm">{(['tasks','productionCards'] as const).map(kind=>{const d=demand(kind);return <div key={kind} className="rounded-lg bg-slate-50 p-2"><dt>{kind==='tasks'?'المهام':'خطوات التكليف'}</dt><dd className="font-bold">{d.known?d.minutes+' دقيقة':'غير متاح'}</dd><dd className="text-xs">تقدير {d.known} · غير مقدر {d.unknown}</dd></div>;})}</dl>
          {RbacService.canOpenScreen(apiService.getCurrentUser(),'reports')&&<p className="flex flex-wrap gap-2 text-xs"><InternalLink path="/reports" navigate={navigate} className={button}>التغطية وحمل الموظفين وتقارير البث المتاحة لك</InternalLink></p>}
          <p className="text-xs text-slate-600">البث: السجل المؤرشف يثبت التشغيل المسجل في النظام، لا تحققاً بصرياً خارجياً. قبول الجسر وحده ليس بثاً.</p>
        </>}
      </>}
    </div>}
    {invalidDates ? <p role="alert" className="text-sm text-rose-800">اختر تاريخ نهاية يوافق تاريخ البداية أو يليه.</p> :
      rowsByGroup.size === 0 && <p className="text-sm text-slate-600">لا توجد سجلات مطابقة.</p>}
    {group === 'stage' && <p className="text-xs text-slate-600">المراحل من حالات السجلات المرتبطة؛ لا تثبت البث أو التسليم. استخدم فتح السجل لإجراء التغيير بصلاحياته الأصلية.</p>}
    <div className={group === 'stage' ? "grid min-w-0 items-start gap-3 lg:grid-cols-2 2xl:grid-cols-3" : "space-y-4"}>
    {(group === 'stage'
      ? Object.values(WORK_FOCUS_STAGE_LABELS).map(label => [label, rowsByGroup.get(label) ?? []] as const)
      : [...rowsByGroup.entries()].sort(([a], [b]) => group === 'date' ? b.localeCompare(a) : group==='timeline' ? a.localeCompare(b) : a.localeCompare(b, 'ar'))).map(([label, links]) =>
      <div key={label} className="min-w-0 rounded-xl border border-slate-200">
        <div className="flex items-center gap-2 bg-slate-50 px-3 py-2">
          <h3 className="break-words text-sm font-bold">{(group === 'date'||group==='timeline') && /^\d{4}-\d{2}-\d{2}$/.test(label) ? arabicDate(label) : label}</h3>
          <span className="rounded-lg bg-white px-2 py-0.5 text-xs text-slate-600">{links.length}</span>
        </div>
        {!links.length && <p className="px-3 py-4 text-xs text-slate-600">لا توجد سجلات في هذه المرحلة.</p>}
        <ul className="divide-y divide-slate-100">
          {links.map(link => <li key={link.kind + ':' + link.recordId} className="px-3 py-2">
            <InternalLink path={localLink(link)} navigate={navigate} className="inline-flex min-h-11 min-w-0 max-w-full items-center break-words font-semibold text-blue-800 hover:underline">{link.title}</InternalLink>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
              <span>{WORK_FOCUS_RECORD_LABELS[link.kind]}</span><span>{recordStatus(link)}</span>
              {rowDate(link) && <span>{arabicDate(rowDate(link))}</span>}
              {link.stationId && <span>{scopeName(link.stationId, catalog.stations)}</span>}
              {link.departmentId && <span>{scopeName(link.departmentId, catalog.departments)}</span>}
              {link.inherited && <span>ارتباط موروث</span>}
            </div>
            {current && insightMap.has(link.kind+':'+link.recordId) && <div className="space-y-1 py-1 text-xs text-slate-700">
              {(()=>{const row=insightMap.get(link.kind+':'+link.recordId)!;return <>
                {row.owner&&<p>المسؤول: {row.owner.name}</p>}{row.deadline&&<p>التسليم: {row.deadline.slice(0,10)}</p>}
                {row.blocked&&<p className="text-amber-800">متوقف{row.blockerOwner?' · مسؤول المتابعة '+row.blockerOwner.name:''}{row.blockerReviewAt?' · مراجعة '+row.blockerReviewAt.slice(0,10):''}</p>}
                {row.dependencies?.length? <p>اعتماد على: {row.dependencies.map(dep=>dep.title).join('، ')}</p>:null}
                {row.template&&<p>القالب: {row.template}</p>}
                {row.deliverables!==undefined&&<p>مخرجات مسجلة: {row.deliverables}</p>}
                {row.milestones?.map((step,i)=><p key={i}>{step.title} · {step.status||'غير محدد'} {step.optional?' (اختياري)':''}{step.owner?' · '+step.owner.name:''}{step.deadline?' · '+step.deadline.slice(0,10):''}</p>)}
                {row.milestonesPartial&&<p>المراحل الظاهرة محدودة بالنطاق.</p>}
                {row.asRun&&<p>التشغيل المسجل في الراندون: {row.asRun.recorded} من {row.asRun.planned} مادة مخططة</p>}
              </>;})()}
            </div>}
            <button type="button" aria-expanded={related === link.kind + ':' + link.recordId}
              className="min-h-11 text-sm font-semibold text-blue-800 hover:underline"
              onClick={() => setRelated(old => old === link.kind + ':' + link.recordId ? undefined : link.kind + ':' + link.recordId)}>
              {related === link.kind + ':' + link.recordId ? 'إخفاء عناصر الإنتاج' : 'عرض عناصر الإنتاج'}
            </button>
            {related === link.kind + ':' + link.recordId && <RelatedProductionPanel source={{ kind: link.kind, id: link.recordId }} initiallyOpen />}
          </li>)}
        </ul>
      </div>)}
    </div>
  </section>;
}
