import { lazy, Suspense, useCallback, useId, useState } from 'react';
import { Building2, ExternalLink, GitBranch, Map as MapIcon, Network, Table2, Users } from 'lucide-react';
import { useLiveData } from '../../hooks/useLiveData';
import { confirmDialog } from '../../services/dialogs';
import { RbacService } from '../../services/rbacService';
import { apiService } from '../../services/api';
import { navigateTo } from '../../services/uiEvents';
import { countLabel } from '../../shared/arabicPlural';
import { departmentIdOf, departmentLocationLabel, departmentsAtStation, departmentsOf, type Department } from '../../shared/departments';
import { buildStationNetwork } from '../../shared/stationNetwork';
import { stationGroupsOf, stationPlacementLabel, stationsOf } from '../../shared/stations';
import { DepartmentsSettings } from './DepartmentsSettings';
import { DepartmentChart } from './DepartmentChart';
import { StationNetworkChart } from './StationNetworkChart';
import { OrganizationChart } from './OrganizationChart';
const ReportOversightDialog = lazy(() => import('../users/ReportOversightDialog').then(m => ({ default: m.ReportOversightDialog })));

const LINK = 'min-h-11 px-3 inline-flex min-w-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white text-start text-xs font-bold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600';
const STATIONS = { one: 'محطة واحدة', two: 'محطتان', few: 'محطات', many: 'محطة' };
const GROUPS = { one: 'مجموعة واحدة', two: 'مجموعتان', few: 'مجموعات', many: 'مجموعة' };
const DEPARTMENTS = { one: 'قسم إداري واحد', two: 'قسمان إداريان', few: 'أقسام إدارية', many: 'قسماً إدارياً' };
const COLLEAGUES = { one: 'زميل واحد', two: 'زميلان', few: 'زملاء', many: 'زميلاً', zero: 'لا زملاء' };

type View = 'complete' | 'network' | 'departments' | 'matrix';

function departmentRows(list: Department[]): { dept: Department; depth: number }[] {
  const ids = new Set(list.map(d => d.id));
  const rows: { dept: Department; depth: number }[] = [];
  const walk = (parentId: string | undefined, depth: number) => {
    for (const department of list) {
      const parent = department.parentId && ids.has(department.parentId) ? department.parentId : undefined;
      if (parent !== parentId || rows.some(row => row.dept.id === department.id)) continue;
      rows.push({ dept: department, depth });
      walk(department.id, depth + 1);
    }
  };
  walk(undefined, 0);
  return rows;
}

export function OrgStructureSettings({ onOpenSection }: { onOpenSection: (section: 'stations' | 'departments') => void }) {
  useLiveData(['settings', 'users']);
  const actor = apiService.getCurrentUser();
  const canEdit = RbacService.hasPermission(actor, 'system.settings');
  const canViewEmployees = RbacService.canOpenScreen(actor, 'users');
  const canDelegate = actor.role === 'SUPER_ADMIN' && RbacService.hasPermission(actor, 'users.manage_roles_permissions');
  const [oversightOpen, setOversightOpen] = useState(false);
  const viewId = useId();
  const [stationDirty, setStationDirty] = useState(false);
  const [stationBusy, setStationBusy] = useState(false);
  const [departmentDirty, setDepartmentDirty] = useState(false);
  const [departmentBusy, setDepartmentBusy] = useState(false);
  const setStationDraft = useCallback((dirty: boolean, busy: boolean) => { setStationDirty(dirty); setStationBusy(busy); }, []);
  const setDepartmentDraft = useCallback((dirty: boolean, busy: boolean) => { setDepartmentDirty(dirty); setDepartmentBusy(busy); }, []);
  const [view, setView] = useState<View>('complete');
  const [editContext, setEditContext] = useState<{ departmentId?: string; stationId?: string; newDepartmentAt?: string }>();
  const [matrixStation, setMatrixStation] = useState('');
  const settings = apiService.getSettings();
  const stations = [...stationsOf(settings)].sort((a, b) => Number(!!b.isMain) - Number(!!a.isMain));
  const groups = stationGroupsOf(settings);
  const allDepartments = departmentsOf(settings);
  const departments = allDepartments.filter(department => !department.archived);
  const users = apiService.getUsers().filter(user => !user.deletedAt && user.isActive !== false);
  const nameOf = (id?: string) => users.find(user => user.id === id)?.fullName;
  const central = users.filter(user => !user.stationId || !stations.some(station => station.id === user.stationId));
  const rows = departmentRows(departments);
  const offered = new Map(stations.map(station => [station.id, new Set(departmentsAtStation(station.id, departments).map(department => department.id))]));
  const centralIds = new Set(central.map(user => user.id));
  const headcounts = new Map<string, number>();
  for (const user of users) {
    const key = JSON.stringify([departmentIdOf(user), centralIds.has(user.id) ? null : user.stationId]);
    headcounts.set(key, (headcounts.get(key) || 0) + 1);
  }
  const count = (departmentId: string, stationId: string | null) => headcounts.get(JSON.stringify([departmentId, stationId])) ?? 0;
  const shownStations = matrixStation ? stations.filter(station => station.id === matrixStation) : stations;
  const network = buildStationNetwork({ stations, stationGroups: groups, users });
  const changeView = async (next: View, context?: typeof editContext) => {
    if (next === view || stationBusy || departmentBusy) return;
    if ((stationDirty || departmentDirty) && !(await confirmDialog({ title: 'تعديلات غير محفوظة', message: 'ما زالت تغييرات الهيكل في المسودة.', confirmLabel: 'مغادرة المخطط', cancelLabel: 'متابعة التحرير' }))) return;
    setDepartmentDirty(false);
    setStationDirty(false);
    setEditContext(context);
    setView(next);
  };
  const views: { id: View; label: string; icon: typeof MapIcon }[] = [
    { id: 'complete', label: 'الهيكل الكامل', icon: Network },
    { id: 'network', label: 'خريطة المحطات', icon: MapIcon },
    { id: 'departments', label: 'مخطط الأقسام', icon: GitBranch },
    { id: 'matrix', label: 'مصفوفة الأقسام والمحطات', icon: Table2 },
  ];

  return (
    <section className="min-w-0 space-y-4 py-2" aria-labelledby="org-structure-title">
      <div className="workspace-heading">
        <div>
          <h2 id="org-structure-title" className="text-lg font-bold text-slate-900">الهيكل التنظيمي</h2>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-700">
            {countLabel(stations.length, STATIONS)}{groups.length ? ` في ${countLabel(groups.length, GROUPS)}` : ''}، {countLabel(departments.length, DEPARTMENTS)}، والزملاء النشطون: {countLabel(users.length, COLLEAGUES)}.
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap gap-2">
          {canEdit && (view === 'network' || view === 'complete') && <button type="button" className={LINK} onClick={() => onOpenSection('stations')}><Network className="size-4 shrink-0" aria-hidden="true" />تعديل المحطات والمجموعات</button>}
          {canEdit && (view === 'departments' || view === 'matrix') && <button type="button" className={LINK} onClick={() => onOpenSection('departments')}><Building2 className="size-4 shrink-0" aria-hidden="true" />تحرير مخطط الأقسام</button>}
          {canViewEmployees && <button type="button" className={LINK} onClick={() => navigateTo.emit('/users')}><Users className="size-4 shrink-0" aria-hidden="true" />المستخدمون والصلاحيات</button>}
          {canDelegate && <button type="button" className={LINK} onClick={() => setOversightOpen(true)}><Network className="size-4 shrink-0" aria-hidden />الإشراف الوظيفي</button>}
        </div>
      </div>
      {canDelegate && oversightOpen && <Suspense fallback={<p role="status">جارٍ فتح الإشراف الوظيفي…</p>}>
        <ReportOversightDialog actor={actor} users={apiService.getUsers()} onClose={() => setOversightOpen(false)} />
      </Suspense>}

      <div data-madar-tabs role="group" aria-label="طرق عرض الهيكل التنظيمي" className="grid min-w-0 grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 sm:w-fit sm:grid-cols-4">
        {views.map(item => {
          const Icon = item.icon;
          return <button key={item.id} type="button" aria-pressed={view === item.id} aria-controls={viewId} disabled={stationBusy || departmentBusy}
            onClick={() => void changeView(item.id)}
            className={'inline-flex min-h-11 min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1.5 py-2 text-xs font-bold leading-tight focus-visible:outline-2 focus-visible:outline-blue-600 sm:flex-row sm:gap-2 sm:px-3 ' +
              (view === item.id ? 'bg-blue-700 text-white' : 'text-slate-700 hover:bg-white')}>
            <Icon size={16} className="shrink-0" aria-hidden="true" />
            <span className="min-w-0 wrap-anywhere">{item.label}</span>
          </button>;
        })}
      </div>

      <div id={viewId} className="min-w-0 space-y-4">
        {view === 'complete' && <OrganizationChart organization={settings.organizationName} stations={stations} groups={groups}
          departments={allDepartments} users={users} canViewEmployees={canViewEmployees}
          canCheckWorkLog={canEdit && RbacService.hasPermission(actor, 'users.view')}
          onEditStation={canEdit ? id => void changeView('network', { stationId: id }) : undefined}
          onEditDepartment={canEdit ? id => void changeView('departments', { departmentId: id }) : undefined}
          onAddDepartment={canEdit ? id => void changeView('departments', { newDepartmentAt: id }) : undefined}
          onManageStations={canEdit ? () => onOpenSection('stations') : undefined} />}
        {view === 'network' && <>
          <StationNetworkChart network={network} stations={stations} initialStationId={editContext?.stationId} canEdit={canEdit} onDraftChange={setStationDraft} onEditStations={() => onOpenSection('stations')} />
          {groups.length > 0 && <ul aria-label="مجموعات المحطات" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {groups.map(group => <li key={group.id} className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
              <div className="font-bold text-slate-900">{group.name}</div>
              <div className="mt-1 text-xs text-slate-700">{group.stationIds.map(id => stations.find(station => station.id === id)?.name).filter(Boolean).join('، ') || 'بلا محطات'}</div>
            </li>)}
          </ul>}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <h3 className="text-sm font-bold text-slate-800">الإدارة المركزية (بلا محطة)</h3>
            <p className="mt-1 text-xs leading-5 text-slate-600">{countLabel(central.length, COLLEAGUES)}. يتابع الزميل بلا محطة كل المحطات، إلا من حُددت له محطات بعينها.</p>
          </div>
        </>}

        {view === 'departments' && (canEdit ? <DepartmentsSettings initialDepartmentId={editContext?.departmentId}
          newDepartmentAt={editContext?.newDepartmentAt} onDirtyChange={setDepartmentDraft} /> : <DepartmentChart departments={allDepartments} stations={stations} users={users} />)}

        {view === 'matrix' && <>
          <div className="space-y-2">
            <div className="workspace-heading">
              <div>
                <h3 id="org-departments-title" className="text-sm font-bold text-slate-800">الأقسام في كل محطة</h3>
                <p className="text-xs text-slate-600">عدد الزملاء النشطين في كل قسم. الشرطة تعني أن القسم غير موجود في تلك المحطة.</p>
              </div>
              <select className="min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm" aria-label="المحطات في المصفوفة"
                value={matrixStation} onChange={event => setMatrixStation(event.target.value)}>
                <option value="">كل المحطات</option>
                {stations.map(station => <option key={station.id} value={station.id}>{stationPlacementLabel(station.id, stations)}</option>)}
              </select>
            </div>
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white focus-visible:outline-2 focus-visible:outline-blue-600" role="region" aria-labelledby="org-departments-title" tabIndex={0}>
              <table className="w-full text-right text-sm">
                <thead><tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-600">
                  <th scope="col" className="sticky start-0 z-10 min-w-36 border-e border-slate-200 bg-slate-50 px-3 py-2.5">القسم</th>
                  {shownStations.map(station => <th key={station.id} scope="col" className="whitespace-nowrap px-3 py-2.5 text-center">{station.name}</th>)}
                  <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-center">بلا محطة</th>
                  <th scope="col" className="px-3 py-2.5 text-center">المجموع</th>
                  <th scope="col" className="min-w-36 px-3 py-2.5">رئيس القسم</th>
                </tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map(({ dept, depth }) => {
                    const perStation = shownStations.map(station => offered.get(station.id)?.has(dept.id) ? count(dept.id, station.id) : null);
                    const centralCount = count(dept.id, null);
                    const total = perStation.reduce<number>((sum, value) => sum + (value || 0), 0) + centralCount;
                    return <tr key={dept.id} className="hover:bg-slate-50/60">
                      <th scope="row" className="sticky start-0 z-10 min-w-36 border-e border-slate-200 bg-white px-3 py-2 text-right font-bold text-slate-800"><span style={{ paddingInlineStart: `${Math.min(depth, 3)}rem` }} className={`inline-block ${depth ? 'font-semibold text-slate-700' : ''}`}>{depth > 0 && <span className="me-1 text-slate-500" aria-hidden="true">└</span>}{dept.name}
                        {(Boolean(dept.stationIds?.length) || dept.parentId) && <span className="block text-xs font-normal leading-5 text-slate-600">{departmentLocationLabel(dept, allDepartments, stations)}</span>}
                      </span></th>
                      {perStation.map((value, index) => <td key={shownStations[index].id} className="px-3 py-2 text-center tabular-nums">{value === null ? <span className="text-slate-500" title="القسم غير موجود في هذه المحطة">—<span className="sr-only">غير موجود</span></span> : <span className={value ? 'font-bold text-slate-900' : 'text-slate-500'}>{value}</span>}</td>)}
                      <td className="px-3 py-2 text-center tabular-nums"><span className={centralCount ? 'font-bold text-slate-900' : 'text-slate-500'}>{centralCount}</span></td>
                      <td className="px-3 py-2 text-center font-bold tabular-nums text-slate-900">{total}</td>
                      <td className="px-3 py-2 text-slate-700">{dept.headUserId ? nameOf(dept.headUserId) || 'حساب غير نشط' : <span className="text-slate-500">—</span>}</td>
                    </tr>;
                  })}
                </tbody>
              </table>
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <h3 className="text-sm font-bold text-slate-800">الإدارة المركزية (بلا محطة)</h3>
            <p className="mt-1 text-xs text-slate-600">{countLabel(central.length, COLLEAGUES)}. يتابع الزميل بلا محطة كل المحطات، إلا من حُددت له محطات بعينها.</p>
            {canViewEmployees && central.length > 0 && <p className="mt-1 text-xs text-slate-500">{central.slice(0, 12).map(user => user.fullName).join('، ')}{central.length > 12 ? '…' : ''}</p>}
            {canViewEmployees && <a href="/users" onClick={event => { event.preventDefault(); navigateTo.emit('/users'); }} className="mt-2 inline-flex min-h-11 items-center gap-1 text-xs font-bold text-blue-700 underline"><ExternalLink className="size-3" aria-hidden="true" />تعديل محطات الزملاء</a>}
          </div>
        </>}
      </div>
    </section>
  );
}
