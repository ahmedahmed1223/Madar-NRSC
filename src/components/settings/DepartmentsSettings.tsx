import { FormSaveBar } from '../common/FormSaveBar';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { confirmNamedChanges, describeNamedRows } from '../../services/dialogs';
import { useEffect, useMemo, useState } from 'react';
import { GitBranch, List, Plus, Save, Search } from 'lucide-react';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
import { isRequestClosed } from '../../shared/production';
import { branchImpact } from '../../shared/settingsWorkImpact';
import { readSettingsWorkImpact } from '../../services/settingsWorkImpact';
import { dataStore } from '../../services/dataStore';
import { SINGLETON_ID } from '../../shared/collections';
import { newId } from '../../shared/ids';
import { departmentOptionLabel, departmentHead, departmentLocationLabel, departmentIdOf, departmentStationIds, departmentsError, departmentsOf, MAX_DEPARTMENTS, REQUEST_DESKS, type Department } from '../../shared/departments';
import { stationPlacementLabel, stationsOf } from '../../shared/stations';
import { matchesQuery } from '../../shared/search';
import { DepartmentChart } from './DepartmentChart';
import { DepartmentFields } from './DepartmentFields';
import { HierarchyOrderButtons, hierarchyNeighbour, swapHierarchyItems } from '../common/HierarchyOrderButtons';

/** Count each linked assignment once even if several steps go to the same desk. */
function departmentUsage(): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (id: string) => counts.set(id, (counts.get(id) || 0) + 1);
  apiService.getUsers().filter((u) => !u.deletedAt).forEach((u) => add(departmentIdOf(u)));
  apiService.getManualRoster().forEach(r => add(r.departmentId));
  apiService.getRosterPlans().forEach(record => add(record.departmentId));
  apiService.getRequests().forEach(r => !r.deletedAt && r.departmentId && add(r.departmentId));
  for (const card of apiService.getCards()) {
    if (!card.deletedAt) {
      for (const id of new Set(card.steps.map(step => step.departmentId))) if (id) add(id);
    }
  }
  return counts;
}

/**
 * «الأقسام الإدارية»: the organisation's departments (غرفة التحرير، الإنتاج، المونتاج…), which route
 * users, duty rosters, requests and assignments. Each may sit under a parent department, have a head
 * (who hears about requests sent to it) and exist at some stations only. A department in use is
 * archived rather than deleted, and ids never change, so history keeps its names.
 */
export function DepartmentsSettings({ onDirtyChange, initialDepartmentId, newDepartmentAt }: {
  onDirtyChange?: (dirty: boolean, busy: boolean) => void;
  initialDepartmentId?: string;
  newDepartmentAt?: string;
} = {}) {
  const [chart, setChart] = useState(true);
  const [query, setQuery] = useState('');
  const [stationFilter, setStationFilter] = useState('');
  const [archiveFilter, setArchiveFilter] = useState('all');
  const [newDepartment] = useState<Department | undefined>(() => {
    const settings = apiService.getSettings();
    if (!newDepartmentAt || departmentsOf(settings).length >= MAX_DEPARTMENTS ||
      !stationsOf(settings).some(station => station.id === newDepartmentAt)) return undefined;
    return { id: newId('dep'), name: '', stationIds: [newDepartmentAt] };
  });
  const [selectedId, setSelectedId] = useState(newDepartment?.id ?? initialDepartmentId);
  const [list, setList] = useState<Department[]>(() => {
    const departments = departmentsOf(apiService.getSettings());
    return newDepartment ? [...departments, newDepartment] : departments;
  });
  const [baseline, setBaseline] = useState(() => JSON.stringify(departmentsOf(apiService.getSettings())));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [conflict, setConflict] = useState(false);
  const selected = list.find(d => d.id === selectedId) ?? list[0];
  const savedIds = useMemo(() => new Set((JSON.parse(baseline) as Department[]).map(d => d.id)), [baseline]);
  const focusName = (id: string) => requestAnimationFrame(() => document.getElementById('dept-name-' + id)?.focus());
  useEffect(() => { if (newDepartment) focusName(newDepartment.id); }, [newDepartment]);
  const select = (id: string) => { setSelectedId(id); focusName(id); };
  const editList = (update: (previous: Department[]) => Department[]) => {
    setError('');
    setSaved(false);
    setList(update);
  };
  const add = (parent?: Department) => {
    const id = newId('dep');
    editList(all => [...all, { id, name: '', parentId: parent?.id }]);
    setQuery(''); setStationFilter(''); setArchiveFilter('all');
    select(id);
  };
  const dirty = JSON.stringify(list) !== baseline;
  const discard = () => {
    if (saving) return;
    const initial = conflict ? departmentsOf(apiService.getSettings()) : JSON.parse(baseline) as Department[];
    if (conflict) setBaseline(JSON.stringify(initial));
    setConflict(false);
    setList(initial);
    setSelectedId(previous => initial.some(department => department.id === previous) ? previous : initial[0]?.id);
    setError('');
    setSaved(false);
  };
  useSettingsFormGuard(dirty, saving, discard);
  useEffect(() => onDirtyChange?.(dirty, saving), [dirty, saving, onDirtyChange]);
  const stations = stationsOf(apiService.getSettings());
  const people = apiService.getUsers().filter((u) => !u.deletedAt && u.isActive !== false).sort((a, b) => a.fullName.localeCompare(b.fullName, 'ar'));
  const usage = useMemo(departmentUsage, []);

  const [leadFilter, setLeadFilter] = useState('');
  const filtered = Boolean(query.trim() || stationFilter || archiveFilter !== 'all' || leadFilter);
  const viewer = apiService.getCurrentUser();
  const requests = RbacService.canOpenScreen(viewer, 'requests') ? apiService.getRequests().filter(row => !row.deletedAt && !isRequestClosed(row.status)) : [];
  const tasks = RbacService.canOpenScreen(viewer, 'tasks') ? apiService.getTasks().filter(task => !['DONE', 'CANCELLED', 'COMPLETED'].includes(task.status)) : [];
  const memberDepts = new Map(people.map(person => [person.id, departmentIdOf(person, list)]));
  const tasksFor = (id: string) => tasks.filter(task => (memberDepts.get(task.assigneeId || task.assignedToId || '') || task.departmentId) === id);
  const eligible = list.filter(department => {
    const scope = departmentStationIds(department, list);
    const head = people.find(person => person.id === departmentHead(department.id, list));
    if (leadFilter === 'head' && head || leadFilter === 'acting' && department.actingHead && Date.parse(department.actingHead.until) > Date.now()) return false;
    return (!stationFilter || !scope || scope.includes(stationFilter)) &&
      (archiveFilter === 'all' || !!department.archived === (archiveFilter === 'archived')) &&
      matchesQuery(query, department.name, head?.fullName, scope && departmentLocationLabel(department, list, stations));
  });
  const chartIds = new Set<string>();
  const byId = new Map(list.map(department => [department.id, department]));
  for (const item of eligible) {
    let id: string | undefined = item.id;
    while (id && !chartIds.has(id)) {
      chartIds.add(id);
      id = byId.get(id)?.parentId;
    }
  }
  const visible = chart ? (selected ? [selected] : []) : eligible;

  const patch = (id: string, changes: Partial<Department>) => editList((all) => all.map((d) => (d.id === id ? { ...d, ...changes } : d)));
  const canRemove = (department: Department) => (!savedIds.has(department.id) || !usage.get(department.id))
    && !list.some(child => child.parentId === department.id);
  const removeDepartment = (department: Department) => {
    if (canRemove(department)) editList(items => items.filter(item => item.id !== department.id));
  };
  const neighbour = (department: Department, direction: -1 | 1) => !filtered &&
    hierarchyNeighbour(list.filter(item => item.parentId === department.parentId), department.id, direction);
  const reorder = (department: Department, direction: -1 | 1) => {
    const peer = neighbour(department, direction);
    if (peer) editList(items => swapHierarchyItems(items, department.id, peer.id));
  };
  const availableStations = (d: Department) => {
    const parent = list.find(other => other.id === d.parentId);
    const allowed = parent && departmentStationIds(parent, list);
    return allowed ? stations.filter(station => allowed.includes(station.id)) : stations;
  };
  const toggleStation = (d: Department, stationId: string) => {
    const available = availableStations(d);
    const current = d.stationIds?.length ? d.stationIds.filter(id => available.some(s => s.id === id)) : available.map(s => s.id);
    const next = current.includes(stationId) ? current.filter((x) => x !== stationId) : [...current, stationId];
    if (!next.length) return;
    patch(d.id, { stationIds: available.every((s) => next.includes(s.id)) ? undefined : next });
  };
  /** Parents a department may take: any other department that is not below it (no loops). */
  const parentOptions = (d: Department) => {
    const below = new Set<string>([d.id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const x of list) if (x.parentId && below.has(x.parentId) && !below.has(x.id)) { below.add(x.id); grew = true; }
    }
    return list.filter((x) => !below.has(x.id) && (!x.archived || d.parentId === x.id));
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (JSON.stringify(departmentsOf(apiService.getSettings())) !== baseline) {
      setConflict(true);
      setSaved(false);
      setError('تغيّر الهيكل أو صلاحيات أحد الأقسام منذ فتح الصفحة. حمّل النسخة الحالية لمراجعتها قبل المتابعة.');
      return;
    }
    const clean = list.map((d) => ({ ...d, name: d.name.trim() }));
    const invalid = departmentsError(clean, { stationIds: stations.map((s) => s.id), previous: JSON.parse(baseline) });
    if (invalid) {
      const unnamed = clean.find(department => !department.name);
      if (unnamed) select(unnamed.id);
      setError(invalid);
      return;
    }
    setSaving(true);
    try {
      const previous = JSON.parse(baseline) as Department[];
      const impact = await readSettingsWorkImpact();
      const { changes, destructive } = describeNamedRows(previous, clean, 'قسم', true);
      for (const old of previous) {
        const next = clean.find(department => department.id === old.id);
        if (!next) continue;
        if (old.requestDeskId !== next.requestDeskId) {
          const specialty = (id?: string) => REQUEST_DESKS.find(desk => desk.id === id)?.name || 'تلقائي حسب نوع القسم';
          changes.push(`توجيه الطلبات الجديدة لقسم «${next.name}» من «${specialty(old.requestDeskId)}» إلى «${specialty(next.requestDeskId)}». تبقى الطلبات الحالية في أقسامها.`);
        }
        const oldLocation = !old.parentId && old.stationIds?.length === 1 ? old.stationIds[0] : undefined;
        const nextLocation = !next.parentId && next.stationIds?.length === 1 ? next.stationIds[0] : undefined;
        if (old.parentId !== next.parentId || oldLocation !== nextLocation) {
          const placement = clean.find(department => department.id === next.parentId)?.name
            ?? stations.find(station => station.id === nextLocation)?.name ?? 'المستوى الرئيسي';
          changes.push('نقل قسم «' + next.name + '» إلى «' + placement + '».');
          const branch = new Set([next.id]);
          for (let depth = 0; depth < clean.length; depth++) {
            const size = branch.size;
            for (const child of clean) if (child.parentId && branch.has(child.parentId)) branch.add(child.id);
            if (branch.size === size) break;
          }
          const totals = branchImpact(impact.tasks, branch);
          changes.push(`أعمال الفرع ضمن صلاحياتك · ${totals.open} مهمة و${totals.requests} طلب مفتوح. بانتظار المراجعة ${totals.decisions}.`);
        }
        const oldHead = departmentHead(old.id, previous);
        const newHead = departmentHead(next.id, clean);
        if (oldHead !== newHead || old.actingHead?.until !== next.actingHead?.until) {
          const name = (id?: string) => people.find(person => person.id === id)?.fullName || 'غير محدّد';
          changes.push(`متابعة «${next.name}» · من ${name(oldHead)} إلى ${name(newHead)}${next.actingHead ? ' حتى ' + new Date(next.actingHead.until).toLocaleString('ar') : ''}. بانتظار المراجعة ${impact.tasks.find(row => row.departmentId === next.id)?.decisions ?? 0} مهمة. تبقى الإسنادات الفردية كما هي.`);
        }
      }
      if (!await confirmNamedChanges(changes, destructive)) return;
      if (JSON.stringify(departmentsOf(apiService.getSettings())) !== baseline) {
        setConflict(true);
        setError('تغيّر الهيكل أثناء المراجعة. حمّل النسخة الحالية ثم أعد المحاولة.');
        return;
      }
      apiService.saveSettings({ departments: clean });
      const result = await dataStore.awaitWrite('settings', SINGLETON_ID);
      if (!result.ok) throw new Error(result.message || 'لم يؤكد الخادم الحفظ');
      setList(clean);
      setBaseline(JSON.stringify(clean));
      setError('');
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ الأقسام');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="@container/departments min-w-0 space-y-4 py-3" aria-label="الأقسام الإدارية">
      <div className="min-w-0 space-y-1">
        <h2 className="text-lg font-bold text-slate-900">الأقسام الإدارية</h2>
        <p className="text-sm text-slate-600 max-w-3xl">
          اختر قسمًا من المخطط ثم اربطه مباشرة بمحطة أو نقطة، أو ضعه تحت قسم أعلى. يُستخدم الهيكل في توجيه التكليفات والطلبات والمناوبات.
        </p>
      </div>
      <fieldset disabled={saving} className="min-w-0 space-y-3">
        <div data-madar-tabs role="group" aria-label="طريقة عرض الأقسام" className="grid grid-cols-2 gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1 sm:w-fit">
          {[{ value: true, icon: GitBranch, title: 'مخطط الهيكل' }, { value: false, icon: List, title: 'قائمة الأقسام' }].map(({ value, icon: Icon, title }) =>
            <button key={title} type="button" aria-pressed={chart === value} onClick={() => setChart(value)}
              className={`inline-flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-md px-2 text-sm font-bold focus-visible:outline-2 focus-visible:outline-blue-600 sm:px-3 ${chart === value ? 'bg-blue-700 text-white' : 'text-slate-700 hover:bg-white'}`}><Icon size={16} className="shrink-0" aria-hidden="true" /><span>{title}</span></button>)}
        </div>
        <div className="grid min-w-0 gap-2 rounded-lg border border-slate-200 bg-white p-2 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
          <label className="relative block sm:col-span-2 xl:col-span-1">
            <span className="sr-only">بحث في الأقسام</span>
            <Search size={16} aria-hidden="true" className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
            <input type="search" placeholder="بحث باسم القسم أو رئيسه أو موقعه…" value={query} onChange={event => setQuery(event.target.value)}
              className="min-h-11 w-full rounded-md border border-slate-300 bg-white pe-2 ps-8 text-sm" />
          </label>
          <select aria-label="تصفية الأقسام حسب المحطة" value={stationFilter} onChange={event => setStationFilter(event.target.value)}
            className="min-h-11 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 text-sm">
            <option value="">كل المحطات</option>
            {stations.map(station => <option value={station.id} key={station.id}>{stationPlacementLabel(station.id, stations)}</option>)}
          </select>
          <select aria-label="حالة القسم" value={archiveFilter} onChange={event => setArchiveFilter(event.target.value)}
            className="min-h-11 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 text-sm">
            <option value="all">كل الحالات</option><option value="active">الأقسام النشطة</option><option value="archived">الأقسام المؤرشفة</option>
          </select>
          <select className="min-h-11 rounded-md border px-2 text-sm" aria-label="متابعة المسؤولية" value={leadFilter} onChange={event => setLeadFilter(event.target.value)}>
            <option value="">كل المسؤوليات</option><option value="head">بلا مسؤول فعّال</option><option value="acting">بلا بديل سارٍ</option>
          </select>
          {filtered && <button type="button" className="min-h-11 rounded-md px-2 text-sm font-semibold text-blue-800 hover:bg-blue-50"
            onClick={() => { setQuery(''); setStationFilter(''); setArchiveFilter('all'); setLeadFilter(''); }}>مسح الفلاتر</button>}
        </div>
        {filtered && <p role="status" className="text-sm text-slate-700">{eligible.length} من {list.length} قسمًا{chart ? ' · تظهر الأقسام الأم للمطابقات' : ''}</p>}
        {!chart && !eligible.length && <p className="rounded-lg border border-slate-200 bg-white p-3 text-sm">لا أقسام تطابق الفلاتر الحالية.</p>}
        <div className={chart ? 'grid min-w-0 items-start gap-3 @3xl/departments:grid-cols-[minmax(0,1.35fr)_minmax(16rem,1fr)]' : ''}>
          {chart && <DepartmentChart departments={list} visibleIds={filtered ? chartIds : undefined} stations={stations} users={people} editor={{
            selectedId: selected?.id,
            parents: selected ? parentOptions(selected) : [],
            onSelect: select,
            onAdd: add,
            onMove: (id, parentId) => patch(id, { parentId }),
            onOrder: direction => { if (selected) reorder(selected, direction); },
            orderUp: !!selected && !!neighbour(selected, -1),
            orderDown: !!selected && !!neighbour(selected, 1),
            onRemove: selected && canRemove(selected) ? () => removeDepartment(selected) : undefined,
            onArchive: selected ? () => patch(selected.id, { archived: selected.archived ? undefined : true }) : undefined,
          }} />}
          <ul className="min-w-0 space-y-3" aria-label={chart ? 'محرر القسم المحدد' : 'الأقسام القابلة للتحرير'}>
            {visible.map((d) => {
              const uses = usage.get(d.id) || 0;
              const decisions = tasksFor(d.id).filter(task => task.status === 'IN_REVIEW');
              const incoming = requests.filter(row => row.departmentId === d.id);
              return (
                <li key={d.id} className={`border rounded-xl p-4 space-y-2 ${d.archived ? 'border-slate-200 bg-slate-50' : 'border-slate-200 bg-white'}`}>
                  {chart ? <h3 className="border-b border-slate-200 pb-2 text-base font-bold text-slate-900">تفاصيل القسم</h3>
                    : <HierarchyOrderButtons label={d.name || 'القسم الجديد'} up={!!neighbour(d, -1)} down={!!neighbour(d, 1)}
                      onMove={direction => reorder(d, direction)} />}
                  <DepartmentFields department={d} parents={parentOptions(d)} stations={stations} availableStations={availableStations(d)} people={people} compact={chart}
                    removable={canRemove(d)} uses={uses} patch={patch} toggleStation={toggleStation}
                    label={(option) => departmentOptionLabel(option, list, stations, people)}
                    onRemove={() => removeDepartment(d)} />
                  {!!(decisions.length + incoming.length) && <details className="text-sm">
                    <summary className="cursor-pointer font-bold">متابعة القسم · {decisions.length} مهمة للمراجعة و{incoming.length} طلب مفتوح</summary>
                    {decisions.map(task => <button type="button" className="block min-h-11 text-blue-800" key={task.id} onClick={() => navigateTo.emit('/tasks/' + encodeURIComponent(task.id))}>{task.title}</button>)}
                    {incoming.map(request => <button type="button" className="block min-h-11 text-blue-800" key={request.id} onClick={() => navigateTo.emit('/requests/' + encodeURIComponent(request.id))}>{request.title}</button>)}
                  </details>}
                </li>
              );
            })}
          </ul>
        </div>
        {!chart && list.length < MAX_DEPARTMENTS && (
          <button type="button" onClick={() => add()} className="min-h-11 inline-flex items-center gap-2 px-4 rounded-lg border border-dashed border-slate-300 text-sm font-bold text-slate-700 hover:bg-slate-50">
            <Plus className="w-4 h-4" />
            إضافة قسم
          </button>
        )}
      </fieldset>
      {error && <p role="alert" className="text-sm font-bold text-rose-700">{error}</p>}
      <FormSaveBar saving={saving} status={saved ? 'حُفظت الأقسام الإدارية' : dirty ? 'تعديلات بانتظار الحفظ' : undefined}>
        <button type="submit" disabled={!dirty || saving} className="min-h-11 px-5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold inline-flex items-center gap-2 disabled:opacity-50">
          <Save className="w-4 h-4" aria-hidden="true" />
          {saving ? 'جارٍ الحفظ…' : 'حفظ الأقسام'}
        </button>
        {!conflict && <button type="button" disabled={!dirty || saving} onClick={discard}
          className="min-h-11 px-3 rounded-lg border border-slate-300 text-sm font-bold disabled:opacity-50">إلغاء التعديلات</button>}
        {conflict && <button type="button" disabled={saving} className="min-h-11 px-3 rounded-lg border border-slate-300 text-sm font-bold" onClick={discard}>تجاهل مسودتي وتحميل النسخة الحالية</button>}
      </FormSaveBar>
    </form>
  );
}
