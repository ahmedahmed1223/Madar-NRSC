import { GregorianDateField } from '../common/GregorianDateReadback';
import { SkeletonRows } from '../common/SkeletonRows';
import { WorkFocusRecordLinks } from '../workFocus/WorkFocusRecordLinks';
import { SearchableSelect } from '../common/SearchableSelect';
import { FormSaveBar } from '../common/FormSaveBar';
import { CheckCircle2, ClipboardList, Clock, Plus, RotateCcw, UserRound, UsersRound, WifiOff } from 'lucide-react';
import { AR, countLabel } from '../../shared/arabicPlural';
import { stationTimeZone } from '../../shared/dates';
import { stationWall } from '../../shared/stationTime';
import { assignedWorkOnly } from '../../shared/assignedWork';
import { WorkLogTimeFields } from './WorkLogTimeFields';
import { WorkLogFieldDisplay, WorkLogSourcePicker } from './WorkLogFields';
import { WORK_LOG_SEARCH_LIMIT, workLogPeriodBounds, type WorkLogPeriod } from '../../shared/workLogListFilters';
import { WorkLogReportPeriod } from './WorkLogReportPeriod';
import { WorkLogFormFields, prefillWorkLogFields } from './WorkLogFormFields';
import { departmentsOf } from '../../shared/departments';
import { WorkLogEntriesTable } from './WorkLogEntriesTable';
import { TrashLink } from '../layout/SectionTrashLink';
import { ChangingCount } from '../common/ChangingCount';
import { workLogActions } from './workLogActions';
import { confirmDialog } from '../../services/dialogs';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { useUiStyle } from '../../hooks/useUiStyle';
import { useFormDraft } from '../../hooks/useFormDraft';
import { DraftStatus } from '../common/DraftStatus';
import { rememberWorkLogRecipient, workLogRecipientScope, WorkLogRecipientPicker, type WorkLogRecipient } from './WorkLogRecipientPicker';
import { WorkLogEntryEditor } from './WorkLogEntryEditor';
import { DepartmentWorkPanel } from '../workload/DepartmentWorkPanel';
import { WorkLogTabs, type WorkLogTab } from './WorkLogTabs';
import { WorkLogReportResults } from './WorkLogReportResults';
import { ChildAchievementsPanel } from './ChildAchievementsPanel';
import { useLiveData } from '../../hooks/useLiveData';
import { PersonalWorkLogReport } from './PersonalWorkLogReport';
import { apiFetch, ApiError } from '../../services/http';
import { createDepartmentLabeler } from '../../services/departmentLabels';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
import { dataStore } from '../../services/dataStore';
import { CgWorkReview } from './CgWorkReview';
import { DailyAchievementSummary } from './DailyAchievementSummary';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { patchWorkLogValues, workLogEntriesError, workLogFieldVisible, type WorkLogDraftEntry, type WorkLogFieldValue } from '../../shared/workLogBatch';
import type { WorkLogConfig, WorkLogTemplate } from '../../shared/workLogTemplates';
import type { CompletedWorkLogItem } from '../../shared/workLogCompletedWork';
import type { WorkLogReportTemplate, WorkLogReviewStatus, workLogReport } from '../../shared/workLogReport';

const input = 'min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-slate-900';
const initialReportFilter = { from: '', to: '', departmentId: '', templateId: '', fieldId: '', employeeId: '', stationId: '', q: '', timeFrom: '', timeTo: '' };
const button = 'min-h-10 rounded-lg border border-slate-300 px-3 font-bold disabled:opacity-50';
function currentRecipientScope() {
  try { return workLogRecipientScope(apiService.getCurrentUser()); }
  catch { return null; }
}
export type Config = WorkLogConfig;
type EditableEntry = WorkLogDraftEntry & { key: number };
export type RecordEntry = WorkLogDraftEntry & { id: string; employeeId: string; employeeName: string; departmentId?: string; workDate: string; createdAt?: string; recordedByName?: string; recordedById?: string;
  status: WorkLogReviewStatus; templateSnapshot: WorkLogTemplate; referenceLabels?: Record<string, string>; referenceListLabels?: Record<string, Record<string, string>>; supervisorName?: string; note?: string; own: boolean; canReview?: boolean; canApprove?: boolean; canReturn?: boolean; canChange?: boolean; canCorrect?: boolean; version?: number;
  canDeleteDuplicate?: boolean; canReturnDuplicate?: boolean };
export type Data = { canReport: boolean; delegated?: boolean; canViewAssignments?: boolean; canExport?: boolean; canRecordForOthers?: boolean; configuration: Config | null; manageable: (Config & { name: string })[]; reportDepartments: { departmentId: string; name: string }[];
  reportEmployees: { employeeId: string; name: string }[];
  reportStations?: { id: string; name: string }[];
  reportTemplates?: WorkLogReportTemplate[];
  entries: RecordEntry[]; completed: CompletedWorkLogItem[]; report: ReturnType<typeof workLogReport> };

export function request<T>(path = '', body?: unknown, method = 'POST') {
  return apiFetch<T>('/api/v1/work-log' + path, body === undefined ? { cache: 'no-store' } : { method, json: body });
}

function keepReportChoices(previous: Data | null, next: Data, query: string): Data {
  if (!previous || previous.delegated || next.delegated || !next.canReport || !new URLSearchParams(query).has('fieldId')) return next;
  const departments = new Set(next.reportDepartments.map(department => department.departmentId));
  const templates = new Map<string, WorkLogReportTemplate>();
  for (const template of [...(previous.reportTemplates ?? []), ...(next.reportTemplates ?? [])]) {
    if (!departments.has(template.departmentId)) continue;
    const key = JSON.stringify([template.departmentId, template.id]);
    const fields = new Map(templates.get(key)?.fields.map(field => [field.id, field]));
    for (const field of template.fields) fields.set(field.id, field);
    templates.set(key, { ...template, fields: [...fields.values()] });
  }
  return { ...next, reportTemplates: [...templates.values()] };
}

export function WorkLogPanel({ onClose, onOpenLink, onOpenOffline, reportOnly = false, initialEntryId: target }: { onClose?: () => void; onOpenLink?: (path: string) => void; onOpenOffline?: () => void; reportOnly?: boolean; initialEntryId?: string | null }) {
  useLiveData(['users', 'roles', 'settings']);
  const { isClassic } = useUiStyle();
  const account = apiService.getCurrentUser();
  const recipientScope = workLogRecipientScope(account);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const settings = apiService.getSettings();
  const labelDepartment = createDepartmentLabeler();
  const zone = stationTimeZone(settings.defaultTimezone) ?? 'UTC';
  const can = (permission: string) => RbacService.hasPermission(account, permission);
  const rights = workLogActions(can);
  const blocked = reportOnly && !rights.view;
  const taskScreen = RbacService.canOpenScreen(account, 'tasks');
  const canAddTask = taskScreen && !!account && (can('tasks.create_assign') ||
    (account.role !== 'ADMIN' && account.role !== 'SUPER_ADMIN' && RbacService.leadsDepartment(account)) ||
    (!assignedWorkOnly(can) && settings.taskWorkflow?.allowAssigneeCreateOwn === true && can('tasks.view')));
  const [listingDate, setListingDate] = useState(() => stationWall(Date.now(), zone).date);
  const todayReport = !reportOnly && target === 'report-today';
  const initialEntryId = todayReport ? null : target;
  const [tab, setTab] = useState<WorkLogTab>(todayReport ? 'report' : 'primary');
  const [showAssignments, setShowAssignments] = useState(false);
  const [snapshot, setData] = useState<Data | null>(null);
  const [delegated, setDelegated] = useState(false);
  const [selectedRecipient, setRecipient] = useState<{ employee: WorkLogRecipient; config: Config; scope: string | null } | null>(null);
  const recipient = selectedRecipient?.scope === recipientScope ? selectedRecipient : null;
  const [switching, setSwitching] = useState(false);
  const [date, setDate] = useState(() => stationWall(Date.now(), zone).date);
  const [entries, setEntries] = useState<EditableEntry[]>([]);
  const addEntryButton = useRef<HTMLButtonElement>(null);
  const entryKey = useRef(0);
  const [busy, setBusy] = useState(false);
  const { isOnline } = useOnlineStatus();
  const [editing, setEditing] = useState<RecordEntry>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  // A report delegation does not grant entry, review or task-management rights.
  const data = reportOnly && (loadError || (!isOnline && snapshot?.delegated)) ? null : snapshot;
  const scopedReport = reportOnly && data?.delegated === true;
  const canViewAssignments = reportOnly && data?.canReport &&
    (data.canViewAssignments === true || (!scopedReport && data.canViewAssignments !== false));
  const canExport = rights.export && data?.canExport === true && (!scopedReport || can('reports.export'));
  const [period, setPeriod] = useState<WorkLogPeriod>('week');
  // A deep link shares this panel with the team report. The rows request
  // drops dates for a single entry, but returning to the report needs them.
  const [reportFilter, setReportFilter] = useState(() => ({
    ...initialReportFilter, ...(reportOnly && workLogPeriodBounds(listingDate, 'week')),
  }));
  const [appliedReport, setAppliedReport] = useState(() =>
    new URLSearchParams(Object.entries(reportFilter).filter(([, value]) => !!value)).toString());
  const appliedParams = new URLSearchParams(appliedReport);
  const range = { from: appliedParams.get('from') || '', to: appliedParams.get('to') || '' };
  const [loadedQuery, setLoadedQuery] = useState<string>();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [reviewFields, setReviewFields] = useState<Record<string, Record<string, WorkLogFieldValue>>>({});
  const [refreshVersion, setRefreshVersion] = useState(0);
  const dataQuery = reportOnly ? '?includeRows=0' + (appliedReport ? '&' + appliedReport : '') : '?metadataOnly=1';
  const reportGeneration = useRef(0);
  const choicesGeneration = useRef(0);
  const latestQuery = useRef(dataQuery);
  const reportRequest = useRef(0);
  useLayoutEffect(() => { latestQuery.current = dataQuery; }, [dataQuery]);
  const isCurrentReport = (query: string, generation: number, requestId: number) =>
    !reportOnly || (reportGeneration.current === generation && latestQuery.current === query && reportRequest.current === requestId);
  const applyReportData = (value: Data, query: string, generation: number, requestId: number) => {
    if (!isCurrentReport(query, generation, requestId)) return;
    const sameScope = !reportOnly || choicesGeneration.current === generation;
    choicesGeneration.current = generation;
    setLoadError('');
    setData(previous => sameScope ? keepReportChoices(previous, value, query) : value);
    setLoadedQuery(query);
  };
  const clearReportScope = () => {
    if (!reportOnly) return;
    setData(null);
    setEditing(undefined);
    setShowAssignments(false);
    setNotes({});
    setReviewFields({});
    setLoadedQuery(undefined);
  };
  const resetDeniedFilter = (failure: unknown) => {
    if (!reportOnly || !(failure instanceof ApiError) || failure.status !== 403 ||
      !['stationId','departmentId','employeeId'].some(key => appliedParams.has(key))) return false;
    // Retry only once with the same dates and no stale organizational filters.
    setReportFilter({ ...initialReportFilter, ...range });
    setAppliedReport(new URLSearchParams(Object.entries(range).filter(([, value]) => !!value)).toString());
    setLoadError('');
    setMessage('تغيّر نطاق المتابعة. أُعيد ضبط الفلاتر مع الاحتفاظ بالفترة المختارة.');
    return true;
  };
  const refresh = async () => {
    setRefreshVersion(value => value + 1);
    const generation = reportGeneration.current;
    const requestId = ++reportRequest.current;
    try {
      const next = await request<Data>(dataQuery);
      applyReportData(next, dataQuery, generation, requestId);
    } catch (failure) {
      if (isCurrentReport(dataQuery, generation, requestId)) {
        clearReportScope();
        if (resetDeniedFilter(failure)) return;
        throw failure;
      }
    }
  };
  useEffect(() => {
    if (!isOnline || blocked) return;
    let active = true;
    let timer = 0;
    const invalidateReport = () => {
      if (!reportOnly) return;
      reportGeneration.current++;
      // Keep the ordinary manager's open row and review draft across reconnects.
      setData(current => current?.delegated ? null : current);
      setLoadedQuery(undefined);
      setLoadError('');
    };
    const update = () => {
      const generation = reportGeneration.current;
      const requestId = ++reportRequest.current;
      void request<Data>(dataQuery)
        .then(value => { if (active) applyReportData(value, dataQuery, generation, requestId); })
        .catch(err => {
          if (active && isCurrentReport(dataQuery, generation, requestId)) {
            clearReportScope();
            if (!resetDeniedFilter(err)) setLoadError(err.message);
          }
        });
    };
    update();
    if (reportOnly) window.addEventListener('offline', invalidateReport);
    const unsubscribe = dataStore.subscribe(event => {
      const scopeChanged = reportOnly && (event.type === 'storage-warning' || (event.type === 'data-changed' &&
        event.collections.some(collection => collection === 'users' || collection === 'roles' || collection === 'settings')));
      if (!scopeChanged && (event.type !== 'data-changed' || !event.collections.some(collection =>
        collection === 'notifications' || collection === 'users' || collection === 'settings' || (reportOnly && collection === 'tasks')))) return;
      if (scopeChanged) { invalidateReport(); clearReportScope(); }
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { setRefreshVersion(value => value + 1); update(); }, 250);
    });
    return () => {
      active = false;
      unsubscribe();
      if (reportOnly) window.removeEventListener('offline', invalidateReport);
      window.clearTimeout(timer);
    };
  }, [dataQuery, isOnline, reportOnly, blocked]);
  const run = async (action: () => Promise<unknown>, success: string, isCurrent = () => true) => {
    setBusy(true); setMessage(''); setError('');
    try {
      const result = await action();
      if (!isCurrent()) return;
      setMessage(typeof result === 'string' ? result : success);
      try {
        await refresh();
      } catch {
        if (isCurrent()) setLoadError('حُفظ التغيير على الخادم. تعذّر تحديث القائمة.');
      }
    } catch (err) { if (isCurrent()) setError(err instanceof Error ? err.message : 'تعذر تنفيذ العملية.'); }
    finally { setBusy(false); }
  };
  const configuration = delegated ? recipient?.config : data?.configuration;
  const templates = configuration?.templates ?? [];
  const canDelegate = data?.canRecordForOthers ?? (!data?.delegated && data?.canReport);
  const beneficiary = delegated ? recipient?.employee.id : account?.id;
  const draftStatus = useFormDraft(
    'work-log:' + account?.id + ':' + beneficiary, Boolean(!reportOnly && account?.id && beneficiary && configuration),
    { date, entries }, value => {
      setDate(value.date);
      const restored = Array.isArray(value.entries) ? value.entries.slice(0, 50)
        .filter(entry => entry && typeof entry.templateId === 'string' && entry.values && typeof entry.values === 'object') : [];
      setEntries(restored.map(entry => ({ ...entry, key: ++entryKey.current })));
    },
  );

  async function changeBeneficiary(next?: WorkLogRecipient) {
    if (busy || switching || (next && next.id === recipient?.employee.id)) return;
    const openedScope = currentRecipientScope();
    setSwitching(true);
    setError('');
    try {
      if (entries.length && draftStatus.error && !await confirmDialog('تعذّر حفظ مسودة الدفعة على هذا الجهاز. هل تريد تغيير صاحب الإنجاز وفقد المسودة؟')) return;
      if (!mounted.current || currentRecipientScope() !== openedScope) return;
      if (next) {
        const result = await request<{ configuration: Config; recipient?: WorkLogRecipient }>('/recipients/' + encodeURIComponent(next.id));
        if (!mounted.current || currentRecipientScope() !== openedScope) return;
        if (result.recipient && result.recipient.id !== next.id) throw new Error('تعذّر التحقق من هوية الموظف. أعد اختياره من نتائج البحث.');
        setRecipient({ employee: result.recipient ?? next, config: result.configuration, scope: openedScope });
      } else {
        setDelegated(value => !value);
        setRecipient(null);
      }
      setEntries([]);
      setDate(stationWall(Date.now(), zone).date);
      setMessage('');
    } catch (err) {
      if (mounted.current && currentRecipientScope() === openedScope) {
        setError(err instanceof Error ? err.message : 'تعذّر تحميل نموذج الموظف.');
      }
    } finally {
      setSwitching(false);
    }
  }
  const patchEntry = (index: number, entry: EditableEntry) =>
    setEntries(items => items.map((item, i) => i === index ? entry : item));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || switching || !isOnline || !entries.length || !configuration || (delegated && !recipient)) return;
    const draft = entries.map(({ templateId, source, values }) => {
      const fields = templates.find(template => template.id === templateId)?.fields ?? [];
      return { templateId, source, values: Object.fromEntries(fields.flatMap(field => {
        if (field.managerOnly || field.kind === 'duration' || !workLogFieldVisible(field, values)) return [];
        const value = values[field.id] ?? (field.kind === 'checkbox' ? false : undefined);
        return value === undefined ? [] : [[field.id, value]];
      })) };
    });
    const validationError = workLogEntriesError(draft, templates);
    if (validationError) {
      setMessage('');
      setError(validationError);
      return;
    }
    const delegatedId = delegated ? recipient?.employee.id : undefined;
    const isCurrentSave = () => !delegatedId || (mounted.current && recipientScope === currentRecipientScope());
    void run(async () => { const result = await request<{ batchId?: string; entryIds?: string[]; pendingCount?: number }>('/entries', { workDate: date,
      ...(delegated && recipient && { employeeId: recipient.employee.id }),
      entries: draft,
    });
      if (!isCurrentSave()) return;
      if (delegatedId && recipientScope &&
          typeof result.batchId === 'string' && result.batchId && Array.isArray(result.entryIds) &&
          result.entryIds.length === draft.length && result.entryIds.every(id => typeof id === 'string' && id)) {
        rememberWorkLogRecipient(recipientScope, delegatedId);
      }
      const nextDate = stationWall(Date.now(), zone).date;
      draftStatus.clearDraft({ date: nextDate, entries: [] });
      setEntries([]);
      setDate(nextDate);
      setListingDate(date);
      setShowAssignments(false);
      setTab('history');
      return result.pendingCount ? 'حُفظت الدفعة. بانتظار اعتماد مدير القسم: ' + result.pendingCount + '.' : undefined;
    }, delegated && recipient ? 'حُفظت دفعة الإنجازات للموظف ' + recipient.employee.name + '.' : 'حُفظت دفعة الإنجازات.', isCurrentSave);
  };
  const cardScreen = RbacService.canOpenScreen(account, 'cards');
  const canConfigureWorkLog = RbacService.canOpenScreen(account, 'work-log-settings');

  async function discardBatch() {
    if (busy || switching) return;
    if (!await confirmDialog({
      title: 'إلغاء دفعة الإنجازات',
      message: 'ستُحذف الإدخالات غير المحفوظة ونسخة الاستعادة لهذه الدفعة.',
      confirmLabel: 'إلغاء الدفعة', cancelLabel: 'متابعة الإدخال', danger: true,
    })) return;
    const nextDate = stationWall(Date.now(), zone).date;
    draftStatus.clearDraft({ date: nextDate, entries: [] });
    setEntries([]);
    setDate(nextDate);
    setError('');
    setMessage('أُلغيت الدفعة غير المحفوظة.');
    requestAnimationFrame(() => addEntryButton.current?.focus());
  }

  const removeDraftEntry = async (entry: EditableEntry) => {
    const hasValues = Object.values(entry.values).some(value =>
      typeof value === 'string' ? Boolean(value.trim()) : Array.isArray(value) ? value.length > 0 : true);
    if ((entry.source || hasValues) && !await confirmDialog({
      title: 'إزالة إنجاز من المسودة',
      message: 'ستُزال بيانات هذا الإنجاز من الدفعة الحالية فقط.',
      confirmLabel: 'إزالة الإنجاز',
      cancelLabel: 'متابعة الإدخال',
      danger: true,
    })) return;
    setEntries(current => current.filter(item => item.key !== entry.key));
  };
  const originalPath = (source: CompletedWorkLogItem['source']) => {
    if (scopedReport && !canViewAssignments) return undefined;
    if (taskScreen && (source.kind === 'task' || source.kind === 'cgBulletin' || source.kind === 'cgDaily')) {
      return '/tasks/' + encodeURIComponent(source.id);
    }
    if (source.kind === 'productionCard' && cardScreen) return '/cards/' + encodeURIComponent(source.id);
    return undefined;
  };
  const open = (path: string) => {
    onClose?.();
    if (onOpenLink) onOpenLink(path);
    else navigateTo.emit(path);
  };
  const linkedWork = (entry: RecordEntry) => {
    if (scopedReport && !canViewAssignments) return undefined;
    const source = entry.source;
    if (source?.kind === 'task' && taskScreen) {
      return { path: '/tasks/' + encodeURIComponent(source.id), label: 'فتح المهمة المرتبطة' };
    }
    if (source?.kind === 'productionCard' && cardScreen) {
      return { path: '/cards/' + encodeURIComponent(source.id), label: 'فتح التكليف المرتبط' };
    }
    return undefined;
  };
  const renderDetails = (entry: RecordEntry) => {
    const allowed = rights.entry(entry);
    const reviewDraftKey = entry.id + ':' + (entry.version ?? 0);
    const recordedDepartment = departmentsOf(settings).find(department => department.id === entry.departmentId);
    return <div className="grid min-w-0 gap-3">
    <p className="font-semibold">{entry.templateSnapshot?.title}</p>
    {reportOnly && entry.departmentId && <p className="text-sm text-slate-600">القسم المسجّل · {recordedDepartment ? labelDepartment(recordedDepartment) : 'قسم سابق'}</p>}
    {!scopedReport && <WorkFocusRecordLinks kind="workLogEntries" recordId={entry.id} />}
    <dl className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {(entry.templateSnapshot?.fields ?? []).filter(field => workLogFieldVisible(field, entry.values) && (!field.managerOnly || entry.values[field.id] !== undefined)).map(field => {
        const value = entry.values[field.id];
        return <div key={field.id} className={'min-w-0' + (field.kind === 'longText' ? ' col-span-full' : '')}>
          <dt className="text-xs font-semibold text-slate-600">{field.label}</dt>
          <dd className="mt-1"><WorkLogFieldDisplay field={field} value={value} referenceLabel={entry.referenceLabels?.[field.id]}
            referenceListLabels={entry.referenceListLabels?.[field.id]} /></dd>
        </div>;
      })}
    </dl>
    {entry.supervisorName && <p className="text-xs text-slate-600">المشرف <bdi>{entry.supervisorName}</bdi></p>}
    {entry.recordedByName && entry.recordedById !== entry.employeeId &&
      <p className="text-xs text-slate-600">وثّقه {entry.recordedByName}</p>}
    {entry.note && <p className="whitespace-pre-wrap break-words text-slate-800">{entry.note}</p>}
    {(allowed.approve || allowed.return) && <div className="grid gap-2 border-t border-slate-200 pt-3">
      {entry.templateSnapshot?.fields?.some(field => field.managerOnly) && <WorkLogFormFields template={entry.templateSnapshot}
        values={{ ...entry.values, ...reviewFields[reviewDraftKey] }} employeeId={entry.employeeId} entryId={entry.id} manager
        onChange={(id, value) => setReviewFields(current => ({ ...current, [reviewDraftKey]: patchWorkLogValues(entry.templateSnapshot, current[reviewDraftKey] ?? {}, id, value) }))} />}
      {reviewFields[reviewDraftKey] && <div className="flex flex-wrap items-center gap-2 text-xs">
        <span role="status">قرار المراجعة لم يُرسل بعد.</span>
        <button type="button" disabled={busy} className="min-h-11 font-semibold text-blue-700"
          onClick={() => setReviewFields(current => {
            const next = { ...current };
            delete next[reviewDraftKey];
            return next;
          })}>تراجع عن تغييرات المراجعة</button>
      </div>}
      {allowed.return && <label className="grid min-w-0 gap-1 text-sm font-semibold">سبب الإرجاع
        <textarea className={input + ' min-h-20 resize-y leading-relaxed'} rows={2} dir="auto" placeholder="أدخل سبب الإرجاع لتفعيل الإرجاع" value={notes[reviewDraftKey] || ''} maxLength={2000} onChange={event => setNotes(current => ({ ...current, [reviewDraftKey]: event.target.value }))} />
      </label>}
      <div className="flex flex-wrap gap-2">
        {allowed.approve && <button type="button" className="min-h-11 rounded-lg bg-blue-600 px-4 font-bold text-white hover:bg-blue-700 disabled:opacity-50" disabled={busy} onClick={() => void run(() => request('/entries/' + entry.id + '/review',
          { status: 'approved', version: entry.version, values: reviewFields[reviewDraftKey] }), 'اعتمد الإنجاز.')}>اعتماد</button>}
        {allowed.return && <button type="button" className="min-h-11 rounded-lg border border-rose-200 bg-white px-4 font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50" disabled={busy || !notes[reviewDraftKey]?.trim()} onClick={() => void run(() => request('/entries/' + entry.id + '/review',
          { status: 'returned', version: entry.version, note: notes[reviewDraftKey], values: reviewFields[reviewDraftKey] }), 'أعيد الإنجاز.')}>إرجاع</button>}
      </div>
    </div>}
    </div>;
  };
  const today = stationWall(Date.now(), zone).date;
  const applyReportPeriod = (nextPeriod: WorkLogPeriod, anchor: string, custom?: typeof range, reset = false) => {
    const dates = custom ?? workLogPeriodBounds(anchor, nextPeriod) ?? { from: '', to: '' };
    const next = { ...(reset ? {} : Object.fromEntries(appliedParams)), ...dates };
    setPeriod(nextPeriod);
    setReportFilter(current => ({ ...(reset ? initialReportFilter : current), ...dates }));
    setError('');
    setAppliedReport(new URLSearchParams(Object.entries(next).filter(([, value]) => !!value)).toString());
  };

  const reportFilterId = useId();
  if (blocked) return <p role="status">لا تملك صلاحية عرض سجلات الفريق.</p>;
  const reportFields = data?.reportTemplates?.find(template =>
    template.departmentId === reportFilter.departmentId && template.id === reportFilter.templateId)?.fields ?? [];
  const removeEntry = (entry: RecordEntry) =>
    request('/entries/' + encodeURIComponent(entry.id), { version: entry.version }, 'DELETE');
  const removeEntries = (selected: RecordEntry[]) => run(async () => {
    let confirmed = 0;
    const errors = new Set<string>();
    for (const entry of selected) {
      try { await removeEntry(entry); confirmed++; }
      catch (error) { errors.add(error instanceof Error ? error.message : 'تعذّر حذف الإنجاز.'); }
    }
    if (errors.size) setError([...errors].slice(0, 3).join(' · '));
    return 'تأكّد حذف ' + confirmed + ' من أصل ' + selected.length + ' في سجل العمل.';
  }, 'حُذفت الإنجازات المحددة.');
  const records = data && (!reportOnly || data.canReport) && <WorkLogEntriesTable key={reportOnly ? (scopedReport ? 'delegated-reports' : 'reports') : tab} employeeId={beneficiary} refreshVersion={refreshVersion} initialEntryId={initialEntryId}
      reportRange={reportOnly && !initialEntryId ? { ...range, reset: all => applyReportPeriod(all ? 'all' : 'week', today) } : undefined}
      groups={reportOnly ? {
        departments: data.reportDepartments.map(department => ({ id: department.departmentId, name: department.name })),
        employees: data.reportEmployees.map(employee => ({ id: employee.employeeId, name: employee.name })),
        stations: data.reportStations ?? [],
      } : undefined}
      showReviewFilter={reportOnly} date={listingDate} onDateChange={setListingDate} zone={zone} originalPath={originalPath}
      delegated={reportOnly ? scopedReport : undefined}
      onScopeChanged={resetGroups => {
        clearReportScope();
        if (!resetGroups) { setLoadError('تغيّر نطاق متابعة سجل العمل. أعد التحقق من الصلاحيات.'); return; }
        setMessage('تغيّر نطاق المتابعة. أُعيد ضبط فلاتر القائمة.');
        void refresh().catch(() => setLoadError('تعذّر تحديث نطاق متابعة سجل العمل.'));
      }}
      onOpenLink={open} linkedWork={linkedWork} renderDetails={renderDetails} rights={rights}
      onDuplicateResolved={success => {
        setError(''); setMessage(success);
        void refresh().catch(() => setLoadError('حُفظ التغيير على الخادم. تعذّر تحديث القائمة.'));
      }}
      busy={busy} bulkDisabled={!isOnline} onEdit={setEditing} onDeleteMany={removeEntries} onDelete={(entry, title) => void (async () => {
        if (!await confirmDialog({ title: 'حذف الإنجاز', message: 'حذف «' + title + '» من سجل العمل؟',
          confirmLabel: 'حذف الإنجاز', danger: true })) return;
        await run(() => removeEntry(entry), 'حُذف الإنجاز من سجل العمل.');
      })()}
      actions={!reportOnly && canAddTask ? <button type="button" onClick={() => open('/tasks/new')}
        className={button + ' inline-flex min-h-11 items-center gap-2 text-slate-700 hover:bg-slate-50'}>
        <Plus size={16} aria-hidden="true" />إضافة مهمة
      </button> : undefined} />;

  const addAchievement = <button ref={addEntryButton} type="button" className={(entries.length ? button : 'w-full rounded-lg bg-blue-700 px-3 font-bold text-white hover:bg-blue-800 disabled:opacity-50 sm:w-auto') + ' inline-flex min-h-11 items-center justify-center gap-2'}
          disabled={busy || switching || entries.length >= 50 || !templates.length}
          onClick={() => {
            const key = ++entryKey.current;
            setEntries(items => [...items, { key, templateId: templates[0].id, values: {} }]);
            requestAnimationFrame(() => document.getElementById('work-log-entry-' + key)?.focus());
          }}><Plus size={17} aria-hidden="true" />إضافة إنجاز</button>;
  return <section data-midone-daily="work-log" dir="rtl" className="grid min-w-0 gap-3 text-sm" aria-labelledby="work-log-title">
    <header className="workspace-heading workspace-actions flex min-w-0 flex-wrap items-center gap-2">
      <h1 id="work-log-title" className="me-auto text-xl font-bold text-slate-900">{reportOnly && !onClose ? 'متابعة سجل العمل' : 'سجل العمل'}</h1>
      {!isClassic && canViewAssignments && !initialEntryId && account && isOnline && (
        <button type="button"
          className={button + ' inline-flex min-h-11 items-center gap-1.5 bg-white text-slate-700 hover:bg-slate-50 aria-expanded:border-blue-600 aria-expanded:bg-blue-50 aria-expanded:text-blue-800'}
          aria-expanded={showAssignments}
          onClick={() => setShowAssignments(previous => !previous)}>
          <span className="sm:hidden">{showAssignments ? 'إخفاء الفريق' : 'أعمال الفريق'}</span>
          <span className="hidden sm:inline">{showAssignments ? 'إخفاء أعمال الفريق' : 'عرض مهام وتكليفات الفريق'}</span>
        </button>
      )}
      {!isClassic && canViewAssignments && !scopedReport && RbacService.canOpenScreen(account, 'workload') && (
        <button type="button" className={button + ' min-h-11 bg-white text-slate-700 hover:bg-slate-50'}
          onClick={() => navigateTo.emit('/workload')}><span className="sm:hidden">المتابعة</span><span className="hidden sm:inline">متابعة المهام والتكليفات</span></button>
      )}
      {!initialEntryId && isOnline && (rights.generalTrash || reportOnly && data?.canReport && rights.duplicateTrash) && <TrashLink path="/trash/work-log" onOpen={path=>navigateTo.emit(path)} className={button+' inline-flex min-h-11 items-center text-blue-800'}>سلة المحذوفات</TrashLink>}
      {reportOnly && !initialEntryId && data?.canReport && <a href="#work-log-analysis" aria-label="الرسوم البيانية والتقرير"
        className={button + (isClassic ? ' inline-flex min-h-11 items-center text-blue-800' : ' inline-flex min-h-11 items-center border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-100')}><span className="sm:hidden">التقرير</span><span className="hidden sm:inline">الرسوم البيانية والتقرير</span></a>}
      {!initialEntryId && (!reportOnly || (data?.canReport && !scopedReport)) && rights.view && can('workLog.view_child_approved') && <ChildAchievementsPanel key={account.id}
        canApprove={rights.approve && can('workLog.approve_child')} canEdit={rights.correct && can('workLog.edit_child')}
        canReturn={rights.return && can('workLog.return_child')} online={isOnline} />}
      {!reportOnly && onOpenOffline && <button type="button" className={button + ' inline-flex min-h-11 items-center gap-2 text-xs text-slate-700 hover:bg-slate-50 sm:text-sm'} onClick={onOpenOffline}><WifiOff size={16} aria-hidden="true" />سجل العمل دون اتصال</button>}
      {initialEntryId && <button type="button" className={button} onClick={() => navigateTo.emit(reportOnly ? '/work-log-reports' : '/work-log')}>عرض كل الإنجازات</button>}
      {onClose && <button type="button" className={button} onClick={onClose}>العودة إلى التقارير</button>}
    </header>
    {(error || (isOnline && loadError)) && (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-rose-800">
        <span>{error || loadError}</span>
        {isOnline && loadError && (
          <button type="button" className={button} onClick={() => { setError(''); setLoadError(''); void refresh().catch(err => setLoadError(err instanceof Error ? err.message : 'تعذّر تحميل سجل العمل.')); }}>
            إعادة المحاولة
          </button>
        )}
      </div>
    )}
    {!isOnline && <p role="status" className="text-xs text-amber-900">{reportOnly ? 'اتصل بالإنترنت للتحقق من نطاق المتابعة وعرض سجلات الفريق.' : 'يمكنك متابعة المسودة على الجهاز. افتح «سجل العمل دون اتصال» لإدخال إنجاز يُرسل عند عودة الاتصال.'}</p>}
    {scopedReport && data?.canReport && <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-700">
      <strong className="text-slate-900">نطاق الإشراف الوظيفي</strong>
      <span>تظهر سجلات المحطات والأقسام المفوّضة لك فقط. تحتاج المراجعة إلى صلاحية مستقلة.</span>
      <span className="font-semibold">{canExport ? 'التصدير متاح' : 'التصدير غير متاح'}</span>
    </p>}
    {message && <p role="status">{message}</p>}
    {isOnline && !data && !loadError && <SkeletonRows showLabel label={reportOnly ? 'جارٍ تحديث التقرير…' : 'جارٍ تحميل سجل العمل…'} variant={reportOnly ? 'cards' : 'list'} />}
    {isClassic && canViewAssignments && !initialEntryId && account && isOnline && <section className="space-y-3 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs sm:p-4">
      <button type="button" className={button + ' min-h-11'} aria-expanded={showAssignments}
        onClick={() => setShowAssignments(previous => !previous)}>{showAssignments ? 'إخفاء أعمال الفريق' : 'عرض مهام وتكليفات الفريق'}</button>
      {showAssignments && <DepartmentWorkPanel key={account.id} currentUser={account} view="team"
        onOpen={({ nav, id }) => open('/' + nav + '/' + encodeURIComponent(id))} />}
    </section>}
    {!isClassic && canViewAssignments && !initialEntryId && account && isOnline && showAssignments && (
      <section aria-label="مهام وتكليفات الفريق" className="space-y-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
        <DepartmentWorkPanel key={account.id} currentUser={account} view="team"
          onOpen={({ nav, id }) => open('/' + nav + '/' + encodeURIComponent(id))} />
      </section>
    )}
    {reportOnly && !initialEntryId && data?.canReport && <>
      <WorkLogReportPeriod key={period + range.from + range.to} period={period} range={range} today={today} onApply={applyReportPeriod} />
      {isOnline && loadedQuery !== dataQuery && !loadError && <p className="text-sm text-slate-600">جارٍ تحديث ملخص الفترة…</p>}
    </>}
    {reportOnly && !initialEntryId && data?.canReport && data.report && isOnline && !loadError && loadedQuery === dataQuery && (
      <dl aria-label="ملخص متابعة سجل العمل" className="midone-daily-kpis grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4 max-sm:[&_dt>span[aria-hidden]]:hidden max-sm:[&>div]:p-2.5">
        <div className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs min-w-0 space-y-1">
          <dt className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-600">
            <span className="truncate">إجمالي الإنجازات</span>
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700" aria-hidden="true">
              <ClipboardList className="h-4 w-4" />
            </span>
          </dt>
          <dd className="font-mono text-2xl font-bold text-slate-900 tabular-nums"><ChangingCount value={data.report.totals.total} className="inline-block" /></dd>
          <dd className="text-2xs text-slate-600 truncate">مُحتسب: {data.report.totals.counted}</dd>
        </div>
        <div className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs min-w-0 space-y-1">
          <dt className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-600">
            <span className="truncate">المعتمد والمسجّل</span>
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700" aria-hidden="true">
              <CheckCircle2 className="h-4 w-4" />
            </span>
          </dt>
          <dd className="font-mono text-2xl font-bold text-emerald-700 tabular-nums"><ChangingCount value={data.report.totals.approved + data.report.totals.recorded} className="inline-block" /></dd>
          <dd className="text-2xs text-slate-600 truncate">معتمد: {data.report.totals.approved} · مسجّل: {data.report.totals.recorded}</dd>
        </div>
        <div className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs min-w-0 space-y-1">
          <dt className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-600">
            <span className="truncate">بانتظار الاعتماد</span>
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700" aria-hidden="true">
              <Clock className="h-4 w-4" />
            </span>
          </dt>
          <dd className={`font-mono text-2xl font-bold tabular-nums ${data.report.totals.pending > 0 ? 'text-amber-700' : 'text-slate-900'}`}><ChangingCount value={data.report.totals.pending} className="inline-block" /></dd>
          <dd className="text-2xs text-slate-600 truncate">{data.report.departments.length} قسم في النطاق</dd>
        </div>
        <div className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs min-w-0 space-y-1">
          <dt className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-600">
            <span className="truncate">المُعاد للتعديل</span>
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-700" aria-hidden="true">
              <RotateCcw className="h-4 w-4" />
            </span>
          </dt>
          <dd className={`font-mono text-2xl font-bold tabular-nums ${data.report.totals.returned > 0 ? 'text-rose-700' : 'text-slate-900'}`}><ChangingCount value={data.report.totals.returned} className="inline-block" /></dd>
          <dd className="text-2xs text-slate-600 truncate">{data.report.employees.length} موظف · {data.report.departments.length} قسم</dd>
        </div>
      </dl>
    )}
    {reportOnly || initialEntryId ? records : <WorkLogTabs label="أقسام سجل العمل"
      active={tab} change={setTab}>
      {tab === 'primary' ? <>
    {!reportOnly && !delegated && data && !configuration && (
      <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
        <div className="space-y-1">
          <p className="font-semibold text-slate-900">التسجيل اليدوي غير مهيّأ لهذا الحساب</p>
          <p className="text-slate-600">{canConfigureWorkLog
            ? 'تحقق من إسناد الحساب لقسم إداري نشط ونماذج العمل المتاحة لذلك القسم.'
            : 'اطلب من مدير القسم أو مدير النظام مراجعة قسم حسابك والنماذج المتاحة لك.'}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canConfigureWorkLog && <button type="button" className={button} onClick={() => open('/work-log-settings')}>فتح إعدادات سجل العمل</button>}
          <button type="button" className={button} onClick={() => { setShowAssignments(false); setTab('history'); }}>عرض الإنجازات السابقة</button>
          {account && isOnline && <button type="button" className={button} onClick={() => { setShowAssignments(true); setTab('history'); }}>حالة مهامي وتكليفاتي</button>}
        </div>
      </div>
    )}
    {(canDelegate || configuration) && <form aria-labelledby="record-achievement" onSubmit={submit} className="midone-work-section midone-log-entry grid min-w-0 gap-3">
      <h2 id="record-achievement" className={entries.length ? 'text-base font-bold' : 'sr-only'}>تسجيل إنجاز جديد</h2>
      <div className="workspace-actions flex min-w-0 flex-wrap items-end gap-x-4 gap-y-3 rounded-xl border border-slate-200/90 bg-white p-3 sm:p-4">
        {canDelegate && <section aria-label="صاحب الإنجاز" className="grid w-full min-w-0 gap-1 sm:w-auto">
          <h3 className="text-xs font-bold text-slate-700">صاحب الإنجاز</h3>
          <div role="group" aria-label="صاحب الإنجاز" className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100">
            <button type="button" aria-pressed={!delegated} disabled={busy || switching}
              className={'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-bold motion-safe:transition-colors sm:px-3 ' + (!delegated ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-700 hover:bg-white')}
              onClick={() => { if (delegated) void changeBeneficiary(); }}><UserRound size={16} aria-hidden="true" />إنجاز لي</button>
            <button type="button" aria-pressed={delegated} disabled={busy || switching}
              className={'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-bold motion-safe:transition-colors sm:px-3 ' + (delegated ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-700 hover:bg-white')}
              onClick={() => { if (!delegated) void changeBeneficiary(); }}><UsersRound size={16} aria-hidden="true" />إنجاز لموظف</button>
          </div>
        </section>}
        {delegated && <div className="min-w-0 basis-full lg:basis-[26rem] lg:grow">
          <WorkLogRecipientPicker currentScope={currentRecipientScope} online={isOnline} selected={recipient?.employee ?? null} disabled={busy || switching}
            onSelect={employee => void changeBeneficiary(employee)} />
        </div>}
        {configuration && <>
          <label className="grid min-w-0 flex-1 basis-44 gap-1 text-xs font-bold text-slate-700 sm:max-w-[17rem]">تاريخ العمل
            <GregorianDateField type="date" className={input + ' min-h-11 min-w-0'} disabled={busy || switching}
              required value={date} onChange={event => setDate(event.target.value)} />
          </label>
          {!entries.length && addAchievement}
        </>}
      </div>
      {configuration && <>
      <p className="text-xs leading-5 text-slate-600">{configuration.graceDays === 0
        ? 'يمكن تسجيل الإنجاز في يوم العمل نفسه فقط.'
        : 'يمكن تسجيل الإنجاز خلال ' + countLabel(configuration.graceDays, { ...AR.day, two: 'يومين' }) + ' من تاريخ العمل.'}</p>
      {recipient && <p className="rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-1.5 text-xs font-semibold text-blue-900">تُسجّل لـ {recipient.employee.name}</p>}
      {templates.some(template => template.profile === 'photography') && <p className="text-slate-700">
        المصور <bdi className="font-semibold">{recipient?.employee.name ?? account?.fullName}</bdi>
        {' · '}{departmentsOf(settings).find(department => department.id === configuration.departmentId)?.name}
      </p>}
      {(draftStatus.dirty || draftStatus.recovered || draftStatus.error) &&
        <fieldset disabled={busy || switching}><DraftStatus draft={draftStatus} /></fieldset>}
      {entries.map((entry, index) => {
        const template = templates.find(item => item.id === entry.templateId);
        return <fieldset key={entry.key} disabled={busy || switching} className="grid min-w-0 gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
        <legend>إنجاز {index + 1}</legend>
        <label>نوع الإنجاز<select id={'work-log-entry-' + entry.key} className={input} value={entry.templateId}
          onChange={event => patchEntry(index, { ...entry, templateId: event.target.value, source: undefined, values: {} })}>
          {templates.map(template => <option key={template.id} value={template.id}>{template.title}{(configuration.requireApproval || template.reviewRequired || template.fields.some(field => field.managerOnly)) && ' · يتطلب اعتمادًا'}</option>)}
        </select></label>
        {template?.profile && <WorkLogSourcePicker key={'source-' + entry.templateId} context={template.profile} value={entry.source}
          employeeId={recipient?.employee.id} onChange={(source, prefill) => patchEntry(index, { ...entry, source, values: prefillWorkLogFields(template, entry.values, prefill) })} />}
        {template && <WorkLogFormFields key={'fields-' + entry.templateId} template={template} employeeId={recipient?.employee.id} workDate={date} values={entry.values}
          draftLabel={!delegated && !recipient && account && isOnline && !busy && !switching && !loadError && loadedQuery === dataQuery
            ? 'إنجاز ' + (index + 1) + ' · ' + template.title + ' · ' + date : undefined}
          onChange={(fieldId, value) => patchEntry(index, { ...entry, values: patchWorkLogValues(template, entry.values, fieldId, value) })} />}
        {!template?.profile && <WorkLogSourcePicker key={'source-' + entry.templateId} value={entry.source} employeeId={recipient?.employee.id}
          onChange={(source, prefill) => patchEntry(index, { ...entry, source, values: template ? prefillWorkLogFields(template, entry.values, prefill) : entry.values })} />}
        <button type="button" className="min-h-11 justify-self-start rounded-lg px-3 font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50" onClick={() => void removeDraftEntry(entry)}>إزالة الإنجاز</button>
      </fieldset>})}
      {(entries.length > 0 || draftStatus.dirty) && <FormSaveBar draft={draftStatus} saving={busy} status={message}>
        {entries.length > 0 && addAchievement}
        {entries.length > 0 && <button type="submit" className="min-h-11 rounded-lg bg-blue-700 px-3 font-bold text-white hover:bg-blue-800 disabled:opacity-50" disabled={busy || switching || !isOnline}>حفظ الدفعة</button>}
        <button type="button" className={button} disabled={busy || switching}
          onClick={() => void discardBatch()}>إلغاء الدفعة</button>
      </FormSaveBar>}
      </>}
    </form>}
    {!delegated && account && isOnline && data && <DailyAchievementSummary key={account.id} />}
      </> : tab === 'history' ? <>
        {account && isOnline && <div data-madar-tabs="" role="group" aria-label="عرض سجل العمل" className="flex flex-wrap gap-2">
          <button type="button" className={button + ' min-h-11 aria-pressed:border-blue-600 aria-pressed:bg-blue-50 aria-pressed:text-blue-800'}
            aria-pressed={!showAssignments} onClick={() => setShowAssignments(false)}>سجل الإنجازات</button>
          <button type="button" className={button + ' min-h-11 aria-pressed:border-blue-600 aria-pressed:bg-blue-50 aria-pressed:text-blue-800'}
            aria-pressed={showAssignments} onClick={() => setShowAssignments(true)}>المهام والتكليفات</button>
        </div>}
        {showAssignments && account && isOnline
          ? <DepartmentWorkPanel key={account.id} currentUser={account} view="personal"
            onOpen={({ nav, id }) => open('/' + nav + '/' + encodeURIComponent(id))} />
          : records}
      </> : <PersonalWorkLogReport initialPeriod={todayReport ? 'today' : 'week'} />}
    </WorkLogTabs>}
    {editing && (!reportOnly || (data?.canReport && (!editing.canCorrect || rights.correct))) && <WorkLogEntryEditor key={editing.id} entry={editing} manage={reportOnly && editing.canCorrect} onClose={() => setEditing(undefined)}
      onSave={async (values, correction) => {
        const path = '/entries/' + encodeURIComponent(editing.id);
        const result = await request<{ pending?: boolean; departmentName?: string }>(path + (correction ? '/correction' : ''),
          { version: editing.version, values, ...correction }, 'PATCH');
        setEditing(undefined);
        setError('');
        if (correction) {
          setMessage((result.departmentName ? 'حُفظ التصحيح ونُقل الإنجاز إلى ' + result.departmentName + '.' : 'حُفظ تصحيح الإنجاز.') +
            (result.pending ? ' الإنجاز بانتظار الاعتماد.' : ''));
        } else {
          setMessage(editing.status === 'returned' ? 'حُفظت التعديلات وأُعيد إرسال الإنجاز للاعتماد.' : 'حُفظ تعديل الإنجاز.');
        }
        try { await refresh(); } catch (err) { setError(err instanceof Error ? err.message : 'تعذّر تحديث سجل العمل.'); }
      }} />}
    {isClassic && canViewAssignments && !scopedReport && RbacService.canOpenScreen(account, 'workload') && <div className="flex flex-wrap gap-2">
      <button type="button" className={button} onClick={() => navigateTo.emit('/workload')}>متابعة المهام والتكليفات</button>
    </div>}
    {reportOnly && data?.canReport && !scopedReport && rights.approve && <CgWorkReview revision={refreshVersion} onApproved={refresh} />}
    {reportOnly && data && !data.canReport && <p>لا توجد أقسام ضمن نطاق تقاريرك.</p>}
    {reportOnly && !initialEntryId && data?.canReport ? <section id="work-log-analysis" aria-labelledby="work-log-analysis-title"
      className={isClassic ? 'grid scroll-mt-24 gap-2 rounded-xl border border-slate-200 bg-white p-4 sm:p-5' : 'grid scroll-mt-24 gap-4 rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5 shadow-2xs'}>
      <h2 id="work-log-analysis-title" className="text-base font-bold text-slate-900">تقرير مخصص لسجل العمل</h2>
      <form aria-label="تصفية تحليل سجل العمل" className="grid min-w-0 gap-3 sm:grid-cols-2" onSubmit={event => {
        event.preventDefault();
        const params = new URLSearchParams(Object.entries(reportFilter).filter(([, value]) => !!value));
        if (reportFilter.from !== range.from || reportFilter.to !== range.to) {
          setPeriod(reportFilter.from || reportFilter.to ? 'custom' : 'all');
        }
        setError('');
        setAppliedReport(params.toString());
      }}>
        <label className="grid min-w-0 gap-1 sm:col-span-2">{reportFilter.fieldId ? 'البحث في الحقل المحدد' : 'بحث تحليل السجل'}
          <input type="search" className={input} value={reportFilter.q} maxLength={WORK_LOG_SEARCH_LIMIT}
            placeholder={reportFilter.fieldId ? 'قيمة الحقل' : 'عنوان أو موظف أو محتوى'} onChange={event => setReportFilter({ ...reportFilter, q: event.target.value })} />
        </label>
        <label className="min-w-0">من تاريخ<GregorianDateField className={input} type="date" max={reportFilter.to || undefined} value={reportFilter.from}
          onChange={event => setReportFilter({ ...reportFilter, from: event.target.value })} /></label>
        <label className="min-w-0">إلى تاريخ<GregorianDateField className={input} type="date" min={reportFilter.from || undefined} value={reportFilter.to}
          onChange={event => setReportFilter({ ...reportFilter, to: event.target.value })} /></label>
        <div className="grid min-w-0 content-start gap-1"><label htmlFor={reportFilterId + '-department'}>القسم</label>
          <SearchableSelect id={reportFilterId + '-department'} label="القسم" className={input + ' w-full'} value={reportFilter.departmentId}
            onChange={departmentId => setReportFilter(current => ({ ...current, departmentId, templateId: '', fieldId: '', employeeId: '' }))}
            options={[{ value: '', label: 'كل الأقسام المتاحة', fixed: true }, ...data.reportDepartments.map(department => ({
              value: department.departmentId, label: labelDepartment({ id: department.departmentId, name: department.name }),
            }))]} />
        </div>
        <label>نموذج الإنجاز<select aria-label="نموذج الإنجاز" className={isClassic ? input : 'min-h-10 w-full rounded-lg border border-slate-300 bg-white ps-3 pe-8 text-slate-900'} value={reportFilter.templateId} disabled={!reportFilter.departmentId}
          onChange={event => setReportFilter({ ...reportFilter, templateId: event.target.value, fieldId: '' })}>
          <option value="">{reportFilter.departmentId ? 'كل نماذج القسم' : 'اختر القسم أولًا'}</option>
          {(data.reportTemplates ?? []).filter(template => template.departmentId === reportFilter.departmentId).map(template =>
            <option key={template.id} value={template.id}>{template.title}</option>)}
        </select></label>
        <label>الحقل المخصص<select className={isClassic ? input : 'min-h-10 w-full rounded-lg border border-slate-300 bg-white ps-3 pe-8 text-slate-900'} value={reportFilter.fieldId} disabled={!reportFilter.templateId}
          onChange={event => setReportFilter({ ...reportFilter, fieldId: event.target.value })}>
          <option value="">{reportFilter.templateId ? 'كل حقول النموذج' : 'اختر النموذج أولًا'}</option>
          {reportFields.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
        </select></label>
        <label>المحطة<select className={isClassic ? input : 'min-h-10 w-full rounded-lg border border-slate-300 bg-white ps-3 pe-8 text-slate-900'} value={reportFilter.stationId}
          onChange={event => setReportFilter({ ...reportFilter, stationId: event.target.value })}>
          <option value="">كل المحطات المتاحة</option>
          {(data.reportStations ?? []).map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
        </select></label>
        <div className="grid min-w-0 content-start gap-1"><label htmlFor={reportFilterId + '-employee'}>الموظف</label>
          <SearchableSelect id={reportFilterId + '-employee'} label="الموظف" className={input + ' w-full'} value={reportFilter.employeeId}
            onChange={employeeId => setReportFilter(current => ({ ...current, employeeId }))}
            options={[{ value: '', label: 'كل الموظفين المتاحين', fixed: true }, ...data.reportEmployees.map(employee => ({
              value: employee.employeeId, label: employee.name,
            }))]} />
        </div>
        <WorkLogTimeFields className="sm:col-span-2" control={input}
          values={{ timeFrom: reportFilter.timeFrom, timeTo: reportFilter.timeTo }}
          onChange={time => setReportFilter(current => ({ ...current, ...time }))} />
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <button className="min-h-11 rounded-lg bg-blue-600 px-4 font-bold text-white hover:bg-blue-700">عرض التقرير</button>
          {Object.values(reportFilter).some(Boolean) && <button type="button" className={button}
            onClick={() => applyReportPeriod('week', today, undefined, true)}>مسح تصفية التحليل</button>}
        </div>
      </form>
      {!isOnline && <p role="status" className="text-slate-600">يتطلب عرض التقرير والرسوم اتصالًا بالخادم.</p>}
      {isOnline && loadedQuery !== dataQuery && !error && !loadError && <p role="status" className="text-slate-600">جارٍ تحديث التقرير…</p>}
      {isOnline && loadedQuery === dataQuery && !loadError && <WorkLogReportResults report={data.report} departments={data.reportDepartments} templates={data.reportTemplates ?? []}
        employees={data.reportEmployees} stations={data.reportStations ?? []} applied={appliedReport} canExport={canExport} />}
    </section> : null}
  </section>;
}
