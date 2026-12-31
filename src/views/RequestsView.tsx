import { UserNameSelect } from '../components/common/UserNameSelect';
import { GregorianDateField } from '../components/common/GregorianDateReadback';
import { createDepartmentLabeler } from '../services/departmentLabels';
import { handlesSupport, supportRecipient, supportTrack } from '../shared/trackSupport';
import { supportDestinations } from '../components/requests/supportDestinations';
import { appLocale, zoneOptions } from '../shared/dateFormat';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { confirmDialog, promptDialog } from '../services/dialogs';
import { navigateTo } from '../services/uiEvents';
import { FilterTabs } from '../components/common/FilterTabs';
import { CollectionPager } from '../components/common/CollectionPager';
import { QueueDateRange } from '../components/common/QueueDateRange';
import { inDayRange } from '../services/logFilters';
import { matchesQuery } from '../shared/search';
import { REQUEST_TYPES } from '../shared/production';
import { copyNeedsAck } from '../shared/montageRequests';
import { isMediaDeliveryRequest, mediaDeliveryQueue } from '../shared/productionWorkQueues';
import React, { useEffect, useRef, useState } from 'react';
import { useQueueFilter } from '../hooks/useQueueFilter';
import { ArrowLeftRight, CheckCircle2, Copy, Edit2, Link2, Plus, Trash2, X } from 'lucide-react';
import type { User } from '../types';
import { apiService } from '../services/api';
import { dataStore } from '../services/dataStore';
import { RbacService } from '../services/rbacService';
import { assignmentScope } from '../shared/assignmentScope';
import { mayHandleDepartmentRequest, requestDestinationStation } from '../shared/requestScope';
import { requestDeskId, requestRecipientMatches } from '../shared/requestDestinations';
import { stationsOf, stationName } from '../shared/stations';
import { departmentIdOf, departmentName, departmentHead, departmentMemberStation, departmentsOf } from '../shared/departments';
import { DeptRequest, isRequestClosed, isVideoReady, requestStatusName, requestTypeOf } from '../shared/production';
import { RequestFormPage } from '../components/requests/RequestFormPage';
import { RequestEpisodeReference } from '../components/requests/RequestEpisodeReference';
import { RequestGraphicText } from '../components/requests/RequestGraphicText';
import { MediaPicker } from '../components/media/MediaPicker';
import { MediaEditRanges } from '../components/media/MediaEditorialPanel';
import { MessageOriginLabel } from '../components/messages/MessageOriginLabel';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { fromLocalInputValue } from '../shared/dates';
import { copyTextToClipboard } from '../services/clipboard';
import { useLiveData } from '../hooks/useLiveData';

const AdministrativeRequestsPanel = React.lazy(() => import('../components/requests/AdministrativeRequestsPanel'));

interface RequestsViewProps {
  focusId?: string | null;
  currentUser: User;
  onOpenNews: (newsId: string) => void;
  onOpenEpisode: (episodeId: string, segmentId?: string) => void;
  focusSegmentId?: string;
  onClearFocus?: () => void;
}

const STATUS_STYLE: Record<string, string> = {
  OPEN: 'bg-blue-50 text-blue-700 border-blue-200',
  ACCEPTED: 'bg-amber-50 text-amber-800 border-amber-200',
  DONE: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  REJECTED: 'bg-rose-50 text-rose-700 border-rose-200',
  CANCELLED: 'bg-slate-100 text-slate-500 border-slate-200',
};

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(appLocale(), { ...zoneOptions(), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const requestOrders = ['recommended', 'newest', 'oldest', 'due'] as const;
type RequestOrder = (typeof requestOrders)[number];

function requestOrder(order: RequestOrder, a: DeptRequest, b: DeptRequest): number {
  const recent = b.createdAt.localeCompare(a.createdAt);
  if (order === 'newest') return recent;
  if (order === 'oldest') return -recent;
  if (order === 'due') return Number(!a.dueAt) - Number(!b.dueAt) ||
    (a.dueAt || '').localeCompare(b.dueAt || '') || recent;
  return Number(b.priority === 'URGENT') - Number(a.priority === 'URGENT') || recent;
}

type RequestTab = 'INBOX' | 'SENT' | 'ALL' | 'DELIVERY';

/** Requests between departments: what my department has to do, and what I asked others for. */
export const RequestsView: React.FC<RequestsViewProps> = ({ currentUser, onOpenNews, onOpenEpisode, focusId, focusSegmentId, onClearFocus }) => {
  const canManage = RbacService.hasPermission(currentUser, 'requests.manage');
  const leadsDepartment = RbacService.leadsDepartment(currentUser);
  const canBrowseTeams = canManage || leadsDepartment;
  const canCreate = RbacService.hasPermission(currentUser, 'requests.create');
  const canUpload = RbacService.hasPermission(currentUser, 'media.upload');
  const canSeeMedia = RbacService.hasPermission(currentUser, 'media.view') && RbacService.canOpenScreen(currentUser, 'media');
  const canSeeNews = RbacService.hasPermission(currentUser, 'news.view') && RbacService.canOpenScreen(currentUser, 'news');
  const canSeeEpisodes = RbacService.canOpenScreen(currentUser, 'episode-workspace') && (RbacService.hasPermission(currentUser, 'programs.view') || RbacService.hasPermission(currentUser, 'rundown.view'));
  const canOpenExactEpisode = RbacService.canOpenScreen(currentUser, 'episode-workspace');
  const { isOnline } = useOnlineStatus();
  const settings = apiService.getSettings();
  const departments = departmentsOf(settings);
  const myDept = departmentIdOf(currentUser, departments);
  const allUsers = apiService.getUsers();
  const stationScope = assignmentScope(currentUser, settings).stations;
  const stations = stationsOf(settings);
  const [stationFilter, setStationFilter] = useQueueFilter(currentUser.id, 'requests', 'station', 'ALL');
  const [statusFilter, setStatusFilter] = useQueueFilter(currentUser.id, 'requests', 'status', 'ALL');
  const labelDepartment = createDepartmentLabeler();
  const [requests, setRequests] = useState<DeptRequest[]>(() => apiService.getRequests());
  const myDepartment = departments.find(department => department.id === myDept);
  const mySpecialty = myDepartment && requestDeskId(myDepartment, departments, stations);
  const showsDeliveryType = (type: typeof REQUEST_TYPES[number]) => isMediaDeliveryRequest(type.id) &&
    (canManage || type.departmentId === mySpecialty || requests.some(r => r.departmentId === myDept && r.type === type.id));
  const canSeeDelivery = REQUEST_TYPES.some(showsDeliveryType);
  const [tab, setTab] = useQueueFilter<RequestTab>(currentUser.id, 'requests', 'tab', 'INBOX', ['INBOX', ...(canCreate ? ['SENT'] : []), ...(canBrowseTeams ? ['ALL'] : []), ...(canSeeDelivery ? ['DELIVERY'] : [])]);
  const defaultDept = canManage && !departments.some(dept => dept.id === myDept) ? departments[0]?.id || '' : myDept;
  const [dept, setDept] = useQueueFilter<string>(currentUser.id, 'requests', 'department', defaultDept, canManage ? departments.map(dept => dept.id) : leadsDepartment ? departments.filter(dept => departmentHead(dept.id, departments) === currentUser.id).map(dept => dept.id) : [myDept]);
  const [showClosed, setShowClosed] = useQueueFilter(currentUser.id, 'requests', 'showClosed', false);
  const [query, setQuery] = useQueueFilter(currentUser.id, 'requests', 'query', '');
  const [typeFilter, setTypeFilter] = useQueueFilter(currentUser.id, 'requests', 'type', 'ALL', REQUEST_TYPES.filter(type => tab !== 'DELIVERY' || showsDeliveryType(type)).map(type => type.id));
  const [urgentOnly, setUrgentOnly] = useQueueFilter(currentUser.id, 'requests', 'urgentOnly', false);
  const [overdueOnly, setOverdueOnly] = useQueueFilter(currentUser.id, 'requests', 'overdueOnly', false);
  const [from, setFrom] = useQueueFilter(currentUser.id, 'requests', 'createdFrom', '');
  const [to, setTo] = useQueueFilter(currentUser.id, 'requests', 'createdTo', '');
  const [order, setOrder] = useQueueFilter<RequestOrder>(currentUser.id, 'requests', 'order', 'recommended', requestOrders);
  useLiveData(['requests', 'productionCards', 'media'], 60_000);
  const [formOpen, setFormOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [editing, setEditing] = useState<DeptRequest | null>(null);
  const [doneFor, setDoneFor] = useState<DeptRequest | null>(null);
  const [proposalFor, setProposalFor] = useState<string | null>(null);
  const [proposalDate, setProposalDate] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const running = useRef(new Set<string>());
  const fetchedReferences = useRef({ userId: currentUser.id, productionCards: new Set<string>(), media: new Set<string>() });
  const [referenceError, setReferenceError] = useState('');
  const [referenceAttempt, setReferenceAttempt] = useState(0);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const focusedRequest = focusId && ENTITY_ID_PATTERN.test(focusId) ? requests.find(request => request.id === focusId && !request.deletedAt) : undefined;
  useEffect(() => {
    let active = true;
    let failed = false;
    if (fetchedReferences.current.userId !== currentUser.id) fetchedReferences.current = { userId: currentUser.id, productionCards: new Set(), media: new Set() };
    const loadInBatches = async (collection: 'productionCards' | 'media', ids: string[]) => {
      const fetched = fetchedReferences.current[collection];
      const pending = [...new Set(ids)].filter(id => id && !fetched.has(id));
      for (let offset = 0; offset < pending.length; offset += 200) {
        const batch = pending.slice(offset, offset + 200);
        batch.forEach(id => fetched.add(id));
        try {
          await dataStore.loadReferences(collection, batch);
        } catch {
          batch.forEach(id => fetched.delete(id));
          failed = true;
        }
      }
    };
    const cardIds = requests.map(request => request.supportCardId).filter((id): id is string => !!id);
    const mediaIds = requests.flatMap(request => [...(request.sourceMediaIds || []), ...(request.resultMediaId ? [request.resultMediaId] : [])]);
    void Promise.all([loadInBatches('productionCards', cardIds), loadInBatches('media', mediaIds)]).then(() => {
      if (active) setReferenceError(failed ? 'تعذر تحميل بعض المواد المرتبطة بالطلبات. أعد المحاولة؛ ستبقى الطلبات ظاهرة.' : '');
    });
    return () => { active = false; };
  }, [requests, referenceAttempt, currentUser.id]);
  useEffect(() => {
    if (!focusId || !ENTITY_ID_PATTERN.test(focusId)) return;
    void dataStore.loadReferences('requests', [focusId]).then(rows => {
      const request = rows[0]?.d as DeptRequest | undefined;
      if (!request) return;
      const mediaIds = [...(request.sourceMediaIds || []), ...(request.resultMediaId ? [request.resultMediaId] : [])];
      if (mediaIds.length) void dataStore.loadReferences('media', mediaIds).catch(() => undefined);
      if (request.supportCardId) void dataStore.loadReferences('productionCards', [request.supportCardId]).catch(() => undefined);
    }).catch(() => undefined);
  }, [focusId]);

  useEffect(
    () =>
      dataStore.subscribe((evt) => {
        if (evt.type === 'sync-status' || (evt.type === 'data-changed' && evt.collections.some(collection => collection === 'requests' || collection === 'media' || collection === 'productionCards'))) setRequests(apiService.getRequests());
      }),
    []
  );

  const assertCurrent = (request: DeptRequest) => {
    const current = apiService.getRequests().find(item => item.id === request.id);
    if (!current || current.status !== request.status || current.updatedAt !== request.updatedAt ||
        current.storyCopy?.revision !== request.storyCopy?.revision || dataStore.hasPendingWrite('requests', request.id)) {
      throw new Error('تغير الطلب. راجع النسخة الحالية قبل تنفيذ الإجراء.');
    }
  };

  const act = async (request: DeptRequest, fn: () => void | Promise<void>, ok: string) => {
    if (!isOnline || running.current.has(request.id) || dataStore.hasPendingWrite('requests', request.id)) return;
    running.current.add(request.id);
    setBusy(new Set(running.current));
    setMessage(null);
    try {
      assertCurrent(request);
      await fn();
      setMessage({ ok: true, text: ok });
      return true;
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'تعذر تنفيذ الإجراء' });
    } finally {
      running.current.delete(request.id);
      setBusy(new Set(running.current));
      setRequests(apiService.getRequests());
    }
  };

  const confirmRequestWrite = async (id: string) => {
    const outcome = await dataStore.awaitWrite('requests', id);
    if (!outcome.ok) throw new Error(outcome.message || 'لم يؤكد الخادم تحديث الطلب بعد.');
  };
  const changeStatus = (request: DeptRequest, changes: Partial<DeptRequest>, success: string) => act(request, async () => {
    apiService.updateRequest(request.id, changes);
    await confirmRequestWrite(request.id);
  }, success);

  const complete = async (request: DeptRequest, resultMediaId?: string) => {
    if (!await confirmDialog({ title: 'إنجاز الطلب', message: `تأكيد إنجاز «${request.title}»${resultMediaId ? ' وتسليم المادة المحددة' : ''}؟`, confirmLabel: 'تأكيد الإنجاز' })) return;
    await act(request, async () => {
      if (resultMediaId) {
        const media = apiService.getMedia().find(item => item.id === resultMediaId);
        if (!media) throw new Error('مادة التسليم غير متاحة.');
        if (request.type === 'MONTAGE' && media.mediaType !== 'VIDEO') throw new Error('اختر فيديو متاحاً لتسليم المونتاج.');
        if (request.type === 'MONTAGE' && !isVideoReady(media.videoStatus)) {
          if (!canUpload) throw new Error('يتطلب تسليم فيديو غير جاهز صلاحية تعديل الوسائط.');
          apiService.updateMedia(media.id, { videoStatus: 'READY', editorId: currentUser.id, editorName: currentUser.fullName });
        }
        const outcome = await dataStore.awaitWrite('media', media.id);
        if (!outcome.ok) throw new Error(outcome.message || 'لم يؤكد الخادم حفظ المادة بعد.');
        assertCurrent(request);
      }
      apiService.updateRequest(request.id, { status: 'DONE', ...(isMediaDeliveryRequest(request.type) ? { resultMediaId } : {}) });
      await confirmRequestWrite(request.id);
    }, resultMediaId ? 'أُنجز الطلب وسُلّمت المادة' : 'أُنجز الطلب');
  };

  const pendingIds = new Set(requests.filter(request => dataStore.hasPendingWrite('requests', request.id)).map(request => request.id));
  const delivery = mediaDeliveryQueue(requests, myDept, canManage, pendingIds);
  const listTab = focusSegmentId ? 'ALL' : (tab === 'DELIVERY' && !canSeeDelivery) || (tab === 'ALL' && !canBrowseTeams) ? 'INBOX' : tab;
  const matchesFilters = (r: DeptRequest) => (stationFilter === 'ALL' || r.stationId === stationFilter)
    && (statusFilter === 'ALL' || r.status === statusFilter)
    && (typeFilter === 'ALL' || r.type === typeFilter)
    && inDayRange(r.createdAt, from, to)
    && (!urgentOnly || r.priority === 'URGENT')
    && (!overdueOnly || (!isRequestClosed(r.status) && !!r.dueAt && Date.parse(r.dueAt) < Date.now()))
    && matchesQuery(query, r.title, r.details, r.requesterName, r.assigneeName, r.addressedToName, r.link?.kind === 'episode' ? undefined : r.link?.title, r.lines || []);
  const deliveryList = delivery.filter(matchesFilters);
  if (order !== 'recommended') deliveryList.sort((a, b) => requestOrder(order, a, b));
  const list = focusedRequest ? [focusedRequest] : listTab === 'DELIVERY' ? deliveryList : requests
      .filter(r => !focusSegmentId || r.link?.kind === 'segment' && r.link.segmentId === focusSegmentId)
      .filter(r => listTab === 'ALL' || (listTab === 'INBOX' ? (supportTrack(r.type) ? handlesSupport(r, currentUser) : r.departmentId === (canBrowseTeams ? dept : myDept)) : r.requesterId === currentUser.id))
      .filter((r) => !!focusSegmentId || showClosed || pendingIds.has(r.id) || !isRequestClosed(r.status))
      .filter(r => !!focusSegmentId || matchesFilters(r))
      .sort((a, b) => requestOrder(order, a, b));

  const newsById = new Map(canSeeNews && list.some(request => request.link?.kind === 'news') ? apiService.getNews().map(item => [item.id, item] as const) : []);
  const episodesById = new Map(canSeeEpisodes && list.some(request => request.link?.episodeId) ? apiService.getEpisodes().map(item => [item.id, item] as const) : []);
  const mediaById = new Map(canSeeMedia && list.some(request => request.resultMediaId || request.sourceMediaIds?.length) ? apiService.getMedia().map(item => [item.id, item] as const) : []);
  const hasMoreRequests = query.trim()
    ? dataStore.collectionSearchHasMore('requests', query.trim())
    : dataStore.collectionHasMore('requests');
  const inboxCount = requests.filter(r => (supportTrack(r.type) ? handlesSupport(r, currentUser) : r.departmentId === myDept) && (pendingIds.has(r.id) || !isRequestClosed(r.status))).length;

  return (
    <div data-midone-daily="requests" className="space-y-5">
      {referenceError && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><span>{referenceError}</span><button type="button" onClick={() => setReferenceAttempt(value => value + 1)} className="min-h-11 rounded-lg border border-amber-400 bg-white px-3 font-semibold">إعادة المحاولة</button></div>}
      {focusId && <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 py-2 text-sm text-slate-700"><span>{focusedRequest ? 'الطلب المحدد' : 'العنصر المطلوب غير متاح؛ يمكنك متابعة العمل من القائمة.'}</span><button type="button" onClick={onClearFocus} className="min-h-11 px-3 inline-flex items-center gap-2 text-blue-700"><X className="w-4 h-4" />عرض جميع الطلبات</button></div>}
      {focusSegmentId && <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 py-2 text-sm text-slate-700">
        <span>طلبات الفقرة: {requests.find(r => r.link?.kind === 'segment' && r.link.segmentId === focusSegmentId)?.link?.title || 'الفقرة المحددة'}</span>
        <button type="button" onClick={onClearFocus} className="min-h-11 px-3 flex items-center gap-2 text-blue-700"><X className="w-4 h-4" />عرض جميع الطلبات</button>
      </div>}
      <div className="workspace-heading flex flex-col items-stretch md:flex-row md:items-end justify-between gap-3">
        <div className="flex-none md:flex-[1_1_19rem]">
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <ArrowLeftRight className="w-5 h-5 text-blue-600" />
            طلبات الأقسام
          </h1>
          <p className="text-xs text-slate-600 mt-1">مونتاج، جرافيك، تجهيز استديو، صوت، إضاءة، أرشيف… كل طلب يصل للقسم المعني ويُتابَع حتى الإنجاز.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
        {!focusId && !focusSegmentId && <button type="button" disabled={!isOnline} onClick={() => setAdminOpen(true)} className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">طلبات إدارية</button>}
        {canCreate && (
          <button type="button" onClick={() => { setEditing(null); setFormOpen(true); }} className="inline-flex items-center gap-1.5 min-h-11 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-2xs transition-colors self-start md:self-center lg:pointer-fine:min-h-9 lg:pointer-fine:py-1.5">
            <Plus className="w-4 h-4" />
            طلب جديد
          </button>
        )}
        </div>
      </div>
      {adminOpen && isOnline && <React.Suspense fallback={<p role="status" className="text-sm text-slate-600">جارٍ تحميل الطلبات الإدارية…</p>}><AdministrativeRequestsPanel key={currentUser.id} currentUser={currentUser} onClose={()=>setAdminOpen(false)} /></React.Suspense>}

      {message && (
        <div role="status" className={`p-3.5 rounded-2xl text-xs font-bold flex justify-between shadow-2xs ${message.ok ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-rose-50 text-rose-700 border border-rose-200'}`}>
          <span>{message.text}</span>
          <button type="button" onClick={() => setMessage(null)} aria-label="إغلاق" className="-m-1 p-1 rounded-lg hover:bg-white/60">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="midone-toolbar midone-request-filters @container/requests space-y-3 rounded-2xl border border-slate-200/90 bg-white p-3 sm:p-4 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <FilterTabs<RequestTab> className="max-sm:w-full"
            label="الطلبات"
            active={listTab}
            onChange={next => {
              if (focusId || focusSegmentId) onClearFocus?.();
              setTab(next);
              setTypeFilter('ALL');
            }}
            tabs={[
              { id: 'INBOX' as const, label: 'الوارد لقسمي', count: inboxCount, tone: 'violet' as const },
              ...(canSeeDelivery ? [{ id: 'DELIVERY' as const, label: 'تسليم الوسائط', count: delivery.length, tone: 'amber' as const }] : []),
              ...(canCreate ? [{ id: 'SENT' as const, label: 'طلباتي', tone: 'blue' as const }] : []),
              ...(canBrowseTeams ? [{ id: 'ALL' as const, label: 'كل الطلبات', tone: 'slate' as const }] : []),
            ]}
          />
          <div className="flex flex-wrap items-center justify-between gap-2 max-sm:w-full">
            <span role="status" className="text-xs font-semibold text-slate-600">{list.length} طلب مطابق</span>
            <button type="button" className="inline-flex min-h-11 lg:pointer-fine:min-h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50/80 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100" onClick={async () => {
              const text = list.map(request => [request.title, requestStatusName(request.status), request.priority === 'URGENT' ? 'عاجل' : '', request.assigneeName || '', request.details || '', request.dueAt || ''].filter(Boolean).join(' · ')).join('\n');
              const copied = await copyTextToClipboard(text || 'لا توجد طلبات تطابق التصفية.');
              setMessage({ ok: copied, text: copied ? 'نُسخ ملخص الطلبات المعروضة.' : 'تعذّر نسخ الملخص.' });
            }}><Copy className="size-4" aria-hidden />نسخ الملخص ({list.length})</button>
          </div>
        </div>

        <div className={`grid grid-cols-1 items-end gap-2 @[300px]/requests:grid-cols-2 @[36rem]/requests:grid-cols-3 ${listTab === 'INBOX' && canBrowseTeams ? '@[65rem]/requests:grid-cols-7' : '@[59rem]/requests:grid-cols-6'}`}>
          <input
            type="search"
            aria-label="بحث في الطلبات"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="بحث بالعنوان أو الشخص أو الخبر…"
            className={`min-h-11 w-full min-w-0 px-3 border border-slate-200 rounded-xl text-sm bg-slate-50/50 focus:bg-white @[300px]/requests:col-span-2 ${listTab === 'INBOX' && canBrowseTeams ? '@[36rem]/requests:col-span-1 @[65rem]/requests:col-span-2' : ''}`}
          />
          {listTab === 'INBOX' && canBrowseTeams && (
            <select value={dept} onChange={(e) => setDept(e.target.value)} aria-label="القسم" className="min-h-11 w-full min-w-0 px-1.5 sm:px-3 border border-slate-200 rounded-xl text-sm bg-white">
              {departments.filter(d => canManage || departmentHead(d.id, departments) === currentUser.id).map((d) => (
                <option key={d.id} value={d.id}>
                  {labelDepartment(d)}
                </option>
              ))}
            </select>
          )}
          <select aria-label="نوع الطلب" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="min-h-11 w-full min-w-0 px-1.5 sm:px-3 border border-slate-200 rounded-xl text-sm bg-white">
            <option value="ALL">كل الأنواع</option>
            {REQUEST_TYPES.filter(type => listTab !== 'DELIVERY' || showsDeliveryType(type)).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <select aria-label="محطة الطلبات" value={stationFilter} onChange={event => setStationFilter(event.target.value)} className="min-h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-1.5 sm:px-3 text-sm"><option value="ALL">كل المحطات المتاحة</option>{stations.filter(station => stationScope.has(station.id)).map(station => <option key={station.id} value={station.id}>{station.name}</option>)}</select>
          <select aria-label="حالة الطلبات" value={statusFilter} onChange={event => { setStatusFilter(event.target.value); if (['DONE', 'REJECTED', 'CANCELLED'].includes(event.target.value)) setShowClosed(true); }} className="min-h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-1.5 sm:px-3 text-sm"><option value="ALL">كل الحالات</option>{['OPEN', 'ACCEPTED', 'DONE', 'REJECTED', 'CANCELLED'].map(status => <option key={status} value={status}>{requestStatusName(status)}</option>)}</select>
          <label className="grid min-w-0 gap-1 text-2xs font-semibold text-slate-600 @[300px]/requests:even:col-span-full @[36rem]/requests:even:col-span-1">ترتيب الطلبات
            <select value={order} onChange={event => setOrder(event.target.value as RequestOrder)} className="min-h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-1.5 sm:px-3 text-sm">
              <option value="recommended">الترتيب المقترح</option><option value="newest">الأحدث طلبًا</option>
              <option value="oldest">الأقدم طلبًا</option><option value="due">أقرب موعد تسليم</option>
            </select>
          </label>
        </div>

        <div className={`grid grid-cols-1 items-end gap-2 border-t border-slate-100 pt-2.5 @[19rem]/requests:grid-cols-2 ${listTab === 'DELIVERY' ? '@[30rem]/requests:grid-cols-3 @[50rem]/requests:grid-cols-5' : '@[39rem]/requests:grid-cols-4 @[59rem]/requests:grid-cols-6'}`}>
          <div className={`col-span-full min-w-0 ${listTab === 'DELIVERY' ? '@[50rem]/requests:col-span-2' : '@[59rem]/requests:col-span-2'}`}>
            <QueueDateRange label="تاريخ إنشاء الطلب" from={from} to={to} onFrom={setFrom} onTo={setTo} />
          </div>
          <label className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-700 cursor-pointer hover:bg-slate-100"><input type="checkbox" checked={urgentOnly} onChange={event => setUrgentOnly(event.target.checked)} className="size-4 accent-red-600" />العاجلة فقط</label>
          <label className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-700 cursor-pointer hover:bg-slate-100"><input type="checkbox" checked={overdueOnly} onChange={event => setOverdueOnly(event.target.checked)} className="size-4 accent-amber-600" />المتأخرة فقط</label>
          {listTab !== 'DELIVERY' && <label className="inline-flex items-center gap-2 min-h-11 rounded-xl border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-700 cursor-pointer hover:bg-slate-100">
            <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} className="w-4 h-4 accent-blue-600" />
            عرض المنجز والمغلق
          </label>}
          <button type="button" className={`min-h-11 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 ${listTab === 'DELIVERY' ? 'col-span-full @[30rem]/requests:col-span-1' : ''}`} onClick={() => {
            setQuery(''); setTypeFilter('ALL'); setUrgentOnly(false); setOverdueOnly(false); setStatusFilter('ALL'); setStationFilter('ALL');
            setFrom(''); setTo(''); setOrder('recommended');
          }}>مسح فلاتر الطلبات</button>
        </div>
      </div>
      {hasMoreRequests && (from || to || order !== 'recommended') && <p className="text-xs text-slate-700">تُحدَّث النتيجة عند تحميل المزيد من الطلبات.</p>}
      {!dataStore.isReady() && <p role="status" className="text-sm text-slate-500">جارٍ تحديث الطلبات…</p>}
      {!isOnline && <p role="status" className="text-sm text-amber-800">لا اتصال بالخادم؛ يمكن مراجعة الطلبات وتحتاج إجراءاتها إلى الاتصال.</p>}

      <div className="space-y-2.5">
        {list.length === 0 && (
          <p className="text-center text-sm leading-relaxed text-slate-600 px-4 py-5 bg-white border border-dashed border-slate-300/80 rounded-2xl shadow-2xs">
            {listTab === 'DELIVERY' ? 'لا توجد طلبات وسائط مطابقة بانتظار التسليم.' : listTab === 'INBOX' ? `لا توجد طلبات مفتوحة لقسم ${departmentName(canManage ? dept : myDept, departments)}.` : showClosed ? 'لا توجد طلبات.' : 'لا توجد طلبات مفتوحة. فعّل «عرض المنجز والمغلق» لرؤية ما سبق.'}
          </p>
        )}
        {list.map((r) => {
          const type = requestTypeOf(r.type);
          const track = supportTrack(r.type);
          const managesRequest = canManage || departmentHead(r.departmentId, departmentsOf(settings)) === currentUser.id;
          const isHandler = track ? handlesSupport(r, currentUser) : mayHandleDepartmentRequest(r, currentUser, managesRequest, stationScope, requestDestinationStation(r, allUsers.find(user => user.id === r.requesterId)), departments);
          const copy = r.storyCopy;
          const needsAcknowledgment = copyNeedsAck(r);
          const desk = copy && departments.find(d => d.id === r.departmentId);
          const canClaim = isHandler && r.status === 'OPEN' && (!r.addressedToId || r.addressedToId === currentUser.id || canManage)
            && (!copy || (desk && departmentMemberStation(currentUser.stationId, desk, departments) === r.stationId));
          const isCopyAssignee = isHandler && r.assigneeId === currentUser.id;
          const canComplete = copy ? isCopyAssignee && r.status === 'ACCEPTED' && !needsAcknowledgment
            : isHandler && ((!track && r.status === 'OPEN') || r.status === 'ACCEPTED');
          const recipients = !track && !copy && managesRequest && !isRequestClosed(r.status) ? allUsers.filter(user =>
            user.id !== r.assigneeId && requestRecipientMatches(user, r.departmentId, r.stationId, departments, settings) &&
            (user.stationId ? stationScope.has(user.stationId) : currentUser.stationScopeIds == null) &&
            RbacService.canOpenScreen(user, 'requests')) : [];
          const reroute = track && isHandler && r.status === 'OPEN' && supportRecipient(currentUser, track, true)
            ? supportDestinations(currentUser, track, false, r.requesterId) : [];
          const sourceCard = track && r.supportCardId && apiService.getCard(r.supportCardId);
          const isRequester = r.requesterId === currentUser.id;
          const pendingWrite = pendingIds.has(r.id);
          const busyRow = busy.has(r.id) || pendingWrite;
          const dueAt = r.dueAt && Number.isFinite(Date.parse(r.dueAt)) ? r.dueAt : undefined;
          const overdue = dueAt && !isRequestClosed(r.status) && Date.parse(dueAt) < Date.now();
          const link = r.link;
          const linkedNews = link?.kind === 'news' && link.newsId && ENTITY_ID_PATTERN.test(link.newsId) ? newsById.get(link.newsId) : undefined;
          const linkedEpisode = link?.kind === 'segment' && link.episodeId && ENTITY_ID_PATTERN.test(link.episodeId) ? episodesById.get(link.episodeId) : undefined;
          const canOpenEpisode = linkedEpisode && (link?.kind !== 'segment' || linkedEpisode.rundown?.some(segment => segment.id === link.segmentId));
          const resultMedia = !pendingWrite && r.resultMediaId ? mediaById.get(r.resultMediaId) : undefined;
          const statusLabel = copy && r.status === 'DONE' && !r.reviewAccepted ? 'بانتظار المراجعة' : requestStatusName(r.status);
          const nextAction = pendingWrite ? 'بانتظار استلام الخادم للتغيير' :
            isRequestClosed(r.status) ? '' :
            r.status === 'OPEN' ? 'استلام الطلب' :
            needsAcknowledgment ? 'مراجعة النص المحدّث وتأكيد استلامه قبل التسليم' :
            r.proposedDueAt ? 'البتّ في الموعد البديل' :
            isMediaDeliveryRequest(r.type) && resultMedia ? 'متابعة تسليم المادة' :
            r.status === 'ACCEPTED' ? 'تنفيذ المطلوب وتسليم النتيجة' : '';
          const nextOwner = r.status === 'OPEN' ? r.addressedToName || departmentName(r.departmentId, departments) :
            r.proposedDueAt && !needsAcknowledgment ? r.requesterName : r.assigneeName || departmentName(r.departmentId, departments);
          return (
            <article key={r.id} className={`midone-request-card bg-white border rounded-2xl p-4 space-y-2 shadow-2xs transition-colors ${r.priority === 'URGENT' && !isRequestClosed(r.status) ? 'border-red-300' : 'border-slate-200/90 hover:border-slate-300'}`}>
              <div className="flex flex-wrap items-center gap-2 text-2xs">
                <span className="px-2 py-0.5 rounded-md bg-violet-50 text-violet-700 font-bold">{type?.name}</span>
                <span className="text-slate-500">إلى: {departmentName(r.departmentId, departments)}</span>
                {r.priority === 'URGENT' && <span className="px-2 py-0.5 rounded-md bg-red-600 text-white font-bold">عاجل</span>}
                <span className={`px-2 py-0.5 rounded-md border font-bold ${pendingWrite ? STATUS_STYLE.ACCEPTED : STATUS_STYLE[r.status]}`}>{pendingWrite ? 'بانتظار تأكيد الخادم' : statusLabel}</span>
                {overdue && <span className="px-2 py-0.5 rounded-md border border-amber-200 bg-amber-50 text-amber-800 font-bold">متأخر</span>}
                <span className="text-slate-500 ms-auto">{when(r.createdAt)}</span>
              </div>
              <h2 className="text-sm font-bold text-slate-900 break-words">{r.title}</h2>
              {nextAction && <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
                <strong className="me-2">الإجراء التالي</strong>{nextAction}{!pendingWrite && nextOwner && <> · <bdi>{nextOwner}</bdi></>}
              </p>}
              <MessageOriginLabel origin={r.messageOrigin} />
              {copy ? <RequestGraphicText key={copy.revision} text={r.details || ''} revision={copy.revision}
                updated={needsAcknowledgment} acknowledged={!pendingWrite && copy.acknowledgedRevision === copy.revision} />
                : r.details && <p className="text-xs text-slate-600 whitespace-pre-line break-words">{r.details}</p>}
              {!!r.sourceMediaIds?.length && <div className="space-y-1.5">
                <h3 className="text-xs font-bold text-slate-700">{track ? 'المواد المطلوبة للمساندة' : 'ملفات المصدر وعلامات المونتاج'}</h3>
                {r.sourceMediaIds.map(id => {
                  const source = mediaById.get(id);
                  return <div key={id} className="p-2 border border-slate-200 rounded-lg text-xs">
                    {source ? <button type="button" className="min-h-9 text-blue-700 hover:underline text-start [overflow-wrap:anywhere]" onClick={() => navigateTo.emit(`/media/${encodeURIComponent(id)}`)}>{source.title || source.fileName}</button>
                      : <span className="text-slate-500">مادة غير متاحة</span>}
                    <MediaEditRanges ranges={source?.editRanges} />
                  </div>;
                })}
              </div>}
              {!copy && r.lines && r.lines.length > 0 && (
                <ul className="text-xs bg-slate-50 border border-slate-200 rounded-xl p-2 ps-6 space-y-0.5 font-bold text-slate-700 list-disc marker:text-slate-400">
                  {r.lines.map((l, i) => (
                    <li key={i} dir="auto">{l}</li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-slate-500">
                <span>
                  من: {r.requesterName}
                  {r.requesterDepartmentId ? ` (${departmentName(r.requesterDepartmentId, departments)})` : ''}
                </span>
                {r.stationId && <span>محطة التنفيذ: {stationName(stations, r.stationId)}</span>}
                {track && (sourceCard ? <button type="button" className="min-h-11 font-semibold text-blue-700" onClick={() => navigateTo.emit(`/cards/${encodeURIComponent(sourceCard.id)}`)}>التكليف الأصلي · {sourceCard.title}</button> : <span>التكليف الأصلي خارج نطاق حسابك</span>)}
                {r.addressedToName && !r.assigneeName && <span className="font-bold text-violet-700">موجّه إلى: {r.addressedToName}</span>}
                {r.assigneeName && !pendingWrite && <span>{r.status === 'OPEN' ? 'آخر مستلم' : 'تولّى الطلب'}: {r.assigneeName}</span>}
                {dueAt ? <span>مطلوب قبل: <time dateTime={dueAt}>{when(dueAt)}</time></span> : !isRequestClosed(r.status) && <span>موعد التسليم غير محدد</span>}
                {link?.kind === 'episode' ? <RequestEpisodeReference userId={currentUser.id}
                  episodeId={link.episodeId} canOpen={canOpenExactEpisode} onOpen={onOpenEpisode} />
                : link && (linkedNews || canOpenEpisode ? (
                  <button
                    type="button"
                    onClick={() => { if (linkedNews) onOpenNews(linkedNews.id); else if (linkedEpisode) onOpenEpisode(linkedEpisode.id, link.kind === 'segment' ? link.segmentId : undefined); }}
                    className="min-h-11 inline-flex items-center gap-1 min-w-0 text-blue-700 hover:underline"
                  >
                    <Link2 className="w-3 h-3 shrink-0" />
                    <span className="break-words min-w-0">{link.title}</span>
                  </button>
                ) : <span>المصدر المرتبط غير متاح</span>)}
                {resultMedia && <button type="button" onClick={() => navigateTo.emit(`/media/${encodeURIComponent(resultMedia.id)}`)} className="min-h-11 text-blue-700 hover:underline break-words min-w-0">المادة المسلّمة: {resultMedia.title || resultMedia.fileName}</button>}
              </div>
              {r.reviewNote && <p className="text-xs text-violet-800">ملاحظة المراجعة: {r.reviewNote}</p>}
              {r.resolution && <p className="text-2xs text-rose-700">السبب: {r.resolution}</p>}
              {!!r.history?.length && <details className="text-xs text-slate-700">
                <summary className="min-h-9 cursor-pointer font-semibold">سجل الطلب</summary>
                <ol className="space-y-1 ps-4">{r.history.map((entry, i) => <li key={i}>
                  {entry.reviewRound && <strong>جولة {entry.reviewRound} · </strong>}
                  {when(entry.at)} · {entry.byName} · {entry.note || requestStatusName(entry.status)}
                  {canSeeMedia && entry.mediaId && <button type="button" className="min-h-11 px-2 font-semibold text-blue-800"
                    onClick={() => navigateTo.emit('/media/' + encodeURIComponent(entry.atSeconds === undefined ? entry.mediaId! : 'review:' + entry.atSeconds + ':' + entry.mediaId))}>
                    فتح النسخة {entry.atSeconds !== undefined && 'عند الثانية ' + entry.atSeconds}
                  </button>}
                </li>)}</ol>
              </details>}

              <fieldset disabled={busyRow || !isOnline} className="flex flex-wrap gap-2 pt-1 min-w-0 disabled:opacity-60">
                {needsAcknowledgment && isCopyAssignee && (
                  <button type="button" onClick={() => changeStatus(r, { storyCopy: { ...copy, acknowledgedRevision: copy.revision } }, 'أكّدت استلام النص المحدّث')}
                    className="min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold">
                    تأكيد استلام النص المحدّث
                  </button>
                )}
                {reroute.length > 0 && <form className="flex flex-wrap items-end gap-2" onSubmit={async event => {
                  event.preventDefault();
                  const id = new FormData(event.currentTarget).get('destination');
                  const person = reroute.find(user => user.id === id);
                  if (person && await confirmDialog({ title: 'نقل طلب المساندة', message: `توجيه «${r.title}» إلى «${person.fullName}»؟`,
                    confirmLabel: 'نقل الطلب' })) {
                    void changeStatus(r, { addressedToId: person.id }, 'أُعيد توجيه طلب المساندة');
                  }
                }}>
                  <span className="grid gap-1 text-xs font-semibold">
                    <UserNameSelect caption="إعادة توجيه المساندة" required name="destination" defaultValue="" className="min-h-11 rounded-lg border px-2">
                      <option value="">اختر زميلاً في المسار</option>{reroute.map(user => <option key={user.id} value={user.id}>{user.fullName}</option>)}
                    </UserNameSelect>
                  </span>
                  <button className="min-h-11 px-2 text-xs font-bold text-blue-700">تأكيد إعادة التوجيه</button>
                </form>}
                {recipients.length > 0 && <form className="flex flex-wrap items-end gap-2" onSubmit={async event => {
                  event.preventDefault();
                  const destination = new FormData(event.currentTarget).get('recipient');
                  const person = recipients.find(user => user.id === destination);
                  if (person && await confirmDialog({ title: 'إعادة إسناد الطلب', message: `إسناد «${r.title}» إلى «${person.fullName}»؟`,
                    confirmLabel: 'إعادة الإسناد' })) {
                    void changeStatus(r, { addressedToId: person.id, status: 'OPEN' }, 'أُعيد إسناد الطلب وأُشعر المستلم');
                  }
                }}><span className="grid gap-1 text-xs font-semibold"><UserNameSelect caption="إعادة إسناد الطلب" required name="recipient" className="min-h-11 max-w-full rounded-lg border px-2"><option value="">اختر زميلاً بالقسم والمحطة</option>{recipients.map(user => <option key={user.id} value={user.id}>{user.fullName}</option>)}</UserNameSelect></span><button type="submit" className="min-h-11 px-2 text-xs font-bold text-blue-700">تأكيد الإسناد</button></form>}
                {r.proposedDueAt && !isRequestClosed(r.status) && <div className="flex flex-wrap items-center gap-2 text-xs" aria-label="الموعد البديل">
                  <span>موعد مقترح <time dateTime={r.proposedDueAt}>{when(r.proposedDueAt)}</time></span>
                  {isRequester && <>
                    <button type="button" className="min-h-11 px-2 font-semibold text-blue-700" onClick={() => changeStatus(r, { dueAt: r.proposedDueAt!, proposedDueAt: null }, 'اعتُمد الموعد البديل')}>اعتماد الموعد</button>
                    <button type="button" className="min-h-11 px-2 font-semibold text-slate-700" onClick={() => changeStatus(r, { proposedDueAt: null }, 'رُفض الموعد البديل')}>رفض الموعد</button>
                  </>}
                </div>}
                {isHandler && !isRequester && !isRequestClosed(r.status) && (proposalFor === r.id ? <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
                  event.preventDefault();
                  const date = fromLocalInputValue(proposalDate);
                  if (date) void changeStatus(r, { proposedDueAt: date }, 'أُرسل الموعد البديل').then(saved => { if (saved) setProposalFor(null); });
                }}>
                  <label className="grid gap-1 text-xs font-semibold">موعد التسليم المقترح
                    <GregorianDateField required type="datetime-local" value={proposalDate} onChange={event => setProposalDate(event.target.value)} className="min-h-11 rounded-lg border border-slate-300 px-2" />
                  </label>
                  <button type="submit" className="min-h-11 px-2 font-semibold text-blue-700">إرسال الاقتراح</button>
                  <button type="button" className="min-h-11 px-2 text-slate-700" onClick={() => setProposalFor(null)}>إلغاء</button>
                </form> : <button type="button" className="min-h-11 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700" onClick={() => { setProposalFor(r.id); setProposalDate(''); }}>اقتراح موعد بديل</button>)}
                {canClaim && (
                  <button type="button" onClick={() => changeStatus(r, { status: 'ACCEPTED' }, 'استلمت الطلب')} className="min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold">
                    استلام الطلب
                  </button>
                )}
                {canComplete && (
                  <button
                    type="button"
                    onClick={() => complete(r)}
                    className="inline-flex items-center gap-1 min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-bold"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    تم الإنجاز
                  </button>
                )}
                {canComplete && isMediaDeliveryRequest(r.type) && (canSeeMedia ? (
                  <button type="button" onClick={() => setDoneFor(r)} className="min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-blue-700">إرفاق مادة وتسليمها</button>
                ) : <span className="self-center text-xs text-slate-600">إرفاق النتيجة يحتاج صلاحية مكتبة الوسائط.</span>)}
                {isHandler && r.status === 'ACCEPTED' && (
                  <button type="button" onClick={() => changeStatus(r, { status: 'OPEN' }, 'أُعيد الطلب للقائمة')} className="min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-600">
                    إعادته للقائمة
                  </button>
                )}
                {isHandler && !isRequestClosed(r.status) && (
                  <button
                    type="button"
                    onClick={async () => {
                      const reason = await promptDialog({ title: 'رفض الطلب', label: 'سبب الرفض', required: true, multiline: true });
                      if (reason && reason.trim()) void changeStatus(r, { status: 'REJECTED', resolution: reason.trim() }, 'رُفض الطلب');
                    }}
                    className="min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg border border-rose-200 text-rose-700 text-xs font-bold"
                  >
                    رفض
                  </button>
                )}
                {(isRequester || canManage) && !isRequestClosed(r.status) && (
                  <button type="button" onClick={async () => (await confirmDialog('إلغاء هذا الطلب؟')) && changeStatus(r, { status: 'CANCELLED' }, 'أُلغي الطلب')} className="min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-600">
                    إلغاء الطلب
                  </button>
                )}
                {!copy && (isRequester || canManage) && r.status === 'OPEN' && (
                  <button type="button" onClick={() => { setEditing(r); setFormOpen(true); }} className="inline-flex items-center gap-1 min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50">
                    <Edit2 className="w-3.5 h-3.5" aria-hidden="true" />
                    تعديل
                  </button>
                )}
                {(isRequester || canManage) && r.status === 'OPEN' && (
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await confirmDialog({ title: 'حذف الطلب', message: `حذف الطلب «${r.title}» نهائياً؟ لن يظهر لقسم ${departmentName(r.departmentId, departments)} بعد الآن.`, confirmLabel: 'حذف الطلب', danger: true });
                      if (ok) void act(r, async () => { apiService.deleteRequest(r.id); await confirmRequestWrite(r.id); }, 'حُذف الطلب');
                    }}
                    className="inline-flex items-center gap-1 min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg border border-red-200 text-red-700 text-xs font-bold hover:bg-red-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    حذف
                  </button>
                )}
                {r.reviewAccepted && <span className="self-center text-xs font-bold text-emerald-800">قُبل التسليم {r.reviewedAt && when(r.reviewedAt)}</span>}
                {(isRequester || managesRequest) && r.status === 'DONE' && !r.reviewAccepted && <button type="button" className="min-h-11 rounded-lg bg-emerald-700 px-3 text-xs font-bold text-white" onClick={() => changeStatus(r, { reviewAccepted: true }, 'قُبل التسليم وأُشعر المنفذ')}>قبول التسليم</button>}
                {(isRequester || managesRequest) && r.status === 'DONE' && (
                  <button type="button" onClick={async () => { const note = await promptDialog({ title: 'إعادة التسليم للتعديل', label: 'ما المطلوب تعديله؟', message: r.resultMediaId ? 'لتحديد التوقيت، ابدأ الملاحظة بالثانية بين معقوفين مثل [42].' : undefined, required: true, multiline: true }); if (note?.trim()) void changeStatus(r, { status: 'ACCEPTED', reviewAccepted: false, reviewNote: note.trim() }, 'أُعيد التسليم للتعديل مع الملاحظة'); }} className="min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-600">
                    إعادة فتح
                  </button>
                )}
                {!copy && (isRequester || managesRequest) && ['REJECTED', 'CANCELLED'].includes(r.status) && (
                  <button type="button" onClick={() => changeStatus(r, { status: 'OPEN' }, 'أُعيد فتح الطلب')} className="min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50">
                    إعادة فتح
                  </button>
                )}
              </fieldset>
            </article>
          );
        })}
      </div>
      <CollectionPager collection="requests" query={query} noun="الطلبات" />

      <RequestFormPage
        isOpen={formOpen}
        editing={editing}
        onClose={() => { setFormOpen(false); setEditing(null); }}
        onCreated={(text) => { setRequests(apiService.getRequests()); setMessage({ ok: true, text }); }}
      />

      {doneFor && (
        <MediaPicker
          isOpen
          onClose={() => setDoneFor(null)}
          selectedIds={doneFor.resultMediaId ? [doneFor.resultMediaId] : []}
          canUpload={canUpload}
          resultMode={doneFor.type === 'MONTAGE' ? 'video' : 'any'}
          onPick={(ids) => {
            if (ids[0]) void complete(doneFor, ids[0]);
          }}
        />
      )}
    </div>
  );
};
