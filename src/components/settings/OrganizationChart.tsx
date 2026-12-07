import React, { useId, useMemo, useState } from 'react';
import { Building2, FolderTree, LayoutList, MapPin, Network, Pencil, Plus, Search, Users } from 'lucide-react';
import { departmentIdOf, departmentLocationLabel, departmentStationIds, type Department } from '../../shared/departments';
import { stationPlacementLabel, type Station, type StationGroup } from '../../shared/stations';
import { matchesQuery } from '../../shared/search';
import type { User } from '../../types';
import { FlowchartCanvas, type FlowchartCanvasEdge, type FlowchartCanvasNode } from '../flowchart/FlowchartCanvas';

type UnitKind = 'institution' | 'station' | 'group' | 'department' | 'shared';
type Unit = {
  id: string;
  entityId: string;
  label: string;
  parent?: string;
  kind: UnitKind;
  location: string;
  manager?: string;
  stationIds?: string[];
};

interface Props {
  organization: string;
  stations: Station[];
  groups: StationGroup[];
  departments: Department[];
  users: User[];
  canViewEmployees: boolean;
  onEditStation?: (id: string) => void;
  onEditDepartment?: (id: string) => void;
  onAddDepartment?: (stationId: string) => void;
  onManageStations?: () => void;
}

const ROOT = 'institution';
const SHARED = 'shared-departments';
const nodeId = (kind: UnitKind, id: string) => kind + ':' + id;
const icons = { institution: Building2, station: MapPin, group: Network, department: FolderTree, shared: FolderTree };
const action = 'inline-flex min-h-11 min-w-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-blue-800 hover:bg-blue-50';
const field = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900';
const number = new Intl.NumberFormat('ar');

function makeUnits({ organization, stations, groups, departments, users }: Props): Unit[] {
  const stationIds = new Set(stations.map(station => station.id));
  const activeDepartments = departments.filter(department => !department.archived);
  const departmentIds = new Set(activeDepartments.map(department => department.id));
  const people = new Map(users.map(user => [user.id, user.fullName]));
  const hierarchy: Unit[] = [{ id: ROOT, entityId: '', label: organization || 'المؤسسة', kind: 'institution', location: 'الإدارة المركزية' }];
  for (const station of stations) {
    hierarchy.push({
      id: nodeId('station', station.id), entityId: station.id, label: station.name, kind: 'station',
      parent: station.parentStationId && stationIds.has(station.parentStationId) ? nodeId('station', station.parentStationId) : ROOT,
      location: stationPlacementLabel(station.id, stations),
    });
  }
  for (const group of groups) {
    hierarchy.push({
      id: nodeId('group', group.id), entityId: group.id, label: group.name, kind: 'group', parent: ROOT, stationIds: group.stationIds,
      location: stations.filter(station => group.stationIds.includes(station.id)).map(station => station.name).join('، ') || 'بلا محطات',
    });
  }
  for (const department of activeDepartments) {
    const scope = departmentStationIds(department, departments)?.filter(id => stationIds.has(id));
    const parent = department.parentId && departmentIds.has(department.parentId) ? nodeId('department', department.parentId)
      : scope?.length === 1 ? nodeId('station', scope[0]) : SHARED;
    hierarchy.push({
      id: nodeId('department', department.id), entityId: department.id, label: department.name, kind: 'department', parent,
      location: departmentLocationLabel(department, departments, stations),
      manager: department.headUserId ? people.get(department.headUserId) : undefined,
    });
  }
  if (hierarchy.some(unit => unit.parent === SHARED)) hierarchy.push({
    id: SHARED, entityId: '', kind: 'shared', label: 'الأقسام المشتركة', location: 'أقسام تتبع المؤسسة أو تعمل في أكثر من موقع', parent: ROOT,
  });
  return hierarchy;
}

export function OrganizationChart(props: Props) {
  const { users, stations, departments, canViewEmployees, onEditStation, onEditDepartment, onAddDepartment, onManageStations } = props;
  const [mode, setMode] = useState<'chart' | 'list'>(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches ? 'list' : 'chart');
  const [selected, setSelected] = useState(ROOT);
  const [expanded, setExpanded] = useState(() => new Set([ROOT]));
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState('');
  const [showEmployees, setShowEmployees] = useState(false);
  const [employeeQuery, setEmployeeQuery] = useState('');
  const heading = useId();
  const peopleId = useId();
  const detailId = useId();
  const units = useMemo(() => makeUnits(props), [props.organization, stations, props.groups, departments, users]);
  const byId = useMemo(() => new Map(units.map(unit => [unit.id, unit])), [units]);
  const matches = useMemo(() => units.filter(unit => matchesQuery(query, unit.label, unit.location, unit.manager || '')), [units, query]);
  const visible = useMemo(() => {
    const included = new Set<string>();
    for (const unit of matches) {
      let current: Unit | undefined = unit;
      while (current && !included.has(current.id)) {
        included.add(current.id);
        current = current.parent ? byId.get(current.parent) : undefined;
      }
    }
    return units.filter(unit => included.has(unit.id));
  }, [units, matches, byId]);
  const chartUnits = useMemo(() => {
    if (mode === 'list' || showAll || query.trim()) return visible;
    return visible.filter(unit => {
      let parent = unit.parent;
      while (parent) {
        if (!expanded.has(parent)) return false;
        parent = byId.get(parent)?.parent;
      }
      return true;
    });
  }, [mode, showAll, query, visible, expanded, byId]);
  const current = chartUnits.find(unit => unit.id === selected) ?? matches[0];
  const parents: Unit[] = [];
  for (let unit = current?.parent ? byId.get(current.parent) : undefined;
    unit && parents.length < byId.size; unit = unit.parent ? byId.get(unit.parent) : undefined) parents.unshift(unit);
  const membersAvailable = canViewEmployees && current?.kind !== 'shared';
  const people = useMemo(() => {
    if (!membersAvailable || !showEmployees || !current) return [];
    return users.filter(user => {
      switch (current.kind) {
        case 'institution': return true;
        case 'station': return user.stationId === current.entityId;
        case 'group': return !!user.stationId && current.stationIds?.includes(user.stationId);
        case 'department': return departmentIdOf(user) === current.entityId;
        case 'shared': return false;
      }
    }).sort((a, b) => a.fullName.localeCompare(b.fullName, 'ar'));
  }, [users, membersAvailable, showEmployees, current]);
  const departmentNames = useMemo(() => new Map(departments.map(department => [department.id, department.name])), [departments]);
  const stationNames = useMemo(() => new Map(stations.map(station => [station.id, station.name])), [stations]);
  const visiblePeople = people.filter(user => matchesQuery(employeeQuery, user.fullName, stationNames.get(user.stationId ?? ''), departmentNames.get(departmentIdOf(user))));
  const geometry = useMemo(() => {
    const childCounts = new Map<string, number>();
    for (const unit of units) if (unit.parent) childCounts.set(unit.parent, (childCounts.get(unit.parent) || 0) + 1);
    const nodes: FlowchartCanvasNode[] = chartUnits.map(unit => ({
      id: unit.id, label: unit.label, description: unit.location,
      meta: unit.manager ? [unit.manager] : childCounts.has(unit.id) ? [number.format(childCounts.get(unit.id)!) + ' عناصر تابعة'] : [],
      shape: unit.kind === 'institution' ? 'main-station' : unit.kind === 'station' ? 'station' : 'state',
      tone: unit.kind === 'institution' ? 'current' : 'neutral',
      testId: 'org-unit-' + unit.id,
    }));
    const visibleIds = new Set(chartUnits.map(unit => unit.id));
    const edges: FlowchartCanvasEdge[] = chartUnits.flatMap(unit => unit.parent ? [{
      source: unit.parent, target: unit.id, id: unit.id, testId: 'org-link-' + unit.id, kind: 'forward',
    }] : []);
    for (const unit of chartUnits.filter(unit => unit.kind === 'group')) {
      for (const station of unit.stationIds ?? []) {
        const target = nodeId('station', station);
        if (visibleIds.has(target)) edges.push({ source: unit.id, target, id: unit.id + target, testId: 'org-group-' + station, kind: 'return' });
      }
    }
    return { nodes, edges };
  }, [chartUnits, units]);
  const branches = new Map<string, Unit[]>();
  for (const unit of visible) {
    const parent = unit.parent || '';
    const items = branches.get(parent) ?? [];
    items.push(unit);
    branches.set(parent, items);
  }
  const pick = (id: string) => {
    setSelected(id);
    setEmployeeQuery('');
    if (window.matchMedia('(max-width: 767px)').matches) requestAnimationFrame(() => {
      const detail = document.getElementById(detailId);
      detail?.focus({ preventScroll: true });
      detail?.scrollIntoView({ block: 'nearest' });
    });
  };
  const renderBranch = (parent: string, depth = 0) => branches.get(parent)?.map(unit => {
    const Icon = icons[unit.kind];
    const selectedUnit = current?.id === unit.id;
    return <li key={unit.id} className="min-w-0">
      <button type="button" aria-pressed={selectedUnit} onClick={() => pick(unit.id)}
        className={'flex min-h-11 w-full min-w-0 items-start gap-2 rounded-lg px-2.5 py-2 text-start ' +
          (selectedUnit ? 'bg-blue-50 text-blue-900' : 'text-slate-900 hover:bg-slate-50')}>
        <Icon size={16} aria-hidden className="mt-0.5 shrink-0" />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <strong className="block text-sm">{unit.label}</strong>
          {unit.kind !== 'institution' && <span className={selectedUnit ? 'text-xs text-blue-900' : 'text-xs text-slate-700'}>{unit.location}</span>}
        </span>
      </button>
      {branches.has(unit.id) && <ul className={depth < 3 ? 'ms-3 border-s border-slate-300 ps-2' : ''}>{renderBranch(unit.id, depth + 1)}</ul>}
    </li>;
  });

  return <section aria-labelledby={heading} className="@container/org-chart min-w-0 overflow-hidden rounded-xl border border-slate-300 bg-white">
    <header className="grid min-w-0 gap-3 border-b border-slate-200 bg-slate-50 p-3 sm:p-4">
      <h3 id={heading} className="flex items-center gap-2 font-bold text-slate-900"><Network size={18} aria-hidden /> المخطط التنظيمي الموحّد</h3>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <label className="relative min-w-0 flex-1 basis-56">
          <span className="sr-only">البحث في المخطط التنظيمي</span>
          <Search size={16} aria-hidden className="absolute start-3 top-3.5 text-slate-600" />
          <input type="search" value={query} onChange={event => { setSelected(''); setQuery(event.target.value); }} maxLength={140}
            placeholder="ابحث عن محطة أو قسم أو رئيس قسم" className={field + ' ps-9'} />
        </label>
        <div role="group" aria-label="عرض المخطط الموحد" className="flex flex-wrap gap-1 rounded-lg border border-slate-200 bg-white p-1">
          <button type="button" aria-pressed={mode === 'chart'} onClick={() => setMode('chart')}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-2.5 text-sm font-semibold aria-pressed:bg-blue-50 aria-pressed:text-blue-900">
            <Network size={16} aria-hidden /> الرسم
          </button>
          <button type="button" aria-pressed={mode === 'list'} onClick={() => setMode('list')}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-2.5 text-sm font-semibold aria-pressed:bg-blue-50 aria-pressed:text-blue-900">
            <LayoutList size={16} aria-hidden /> قائمة الهيكل
          </button>
        </div>
      </div>
      {query.trim() ? <p role="status" className="text-xs text-slate-700">العناصر المطابقة {number.format(matches.length)}</p>
        : mode === 'chart' && <button type="button" className="min-h-11 justify-self-start rounded-md px-2 text-sm font-semibold text-blue-800 hover:bg-blue-50"
          aria-pressed={showAll} onClick={() => {
            if (showAll) { setExpanded(new Set([ROOT])); setSelected(ROOT); }
            setShowAll(open => !open);
          }}>{showAll ? 'العودة إلى المستوى الأول' : 'إظهار كل الفروع'}</button>}
    </header>
    <div className="grid min-w-0 @3xl/org-chart:grid-cols-[minmax(0,1fr)_minmax(15rem,18rem)]">
    {!current ? <p className="p-4 text-sm text-slate-700">لا عناصر تطابق البحث.</p>
      : mode === 'chart' ? <FlowchartCanvas nodes={geometry.nodes} edges={geometry.edges} autoLayout selectedId={current.id} onSelect={pick}
        label="تسلسل المؤسسة والمحطات والأقسام" directed={false} height={450} />
        : <ul className="max-h-[30rem] min-w-0 space-y-1 overflow-y-auto p-2 sm:p-3" aria-label="تسلسل المؤسسة والمحطات والأقسام">{renderBranch('')}</ul>}
    {current && <div id={detailId} tabIndex={-1} className="min-w-0 space-y-3 border-t border-slate-200 p-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600 sm:p-4 @3xl/org-chart:border-s @3xl/org-chart:border-t-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          {parents.length > 0 && <nav aria-label="مسار العنصر في الهيكل" className="flex flex-wrap items-center gap-x-1 text-xs text-slate-700">
            {parents.map(parent => <React.Fragment key={parent.id}>
              <button type="button" className="min-h-9 text-start font-semibold text-blue-800 hover:underline" onClick={() => pick(parent.id)}>{parent.label}</button>
              <span aria-hidden="true">/</span>
            </React.Fragment>)}
          </nav>}
          <h4 className="font-bold text-slate-900 [overflow-wrap:anywhere]">{current.label}</h4>
          {current.kind !== 'institution' && <p className="text-sm text-slate-700">{current.location}</p>}
          {current.manager && <p className="text-sm text-slate-700">رئيس القسم {current.manager}</p>}
        </div>
        <div className="flex min-w-0 flex-wrap gap-2">
          {mode === 'chart' && !showAll && !query.trim() && current.id !== ROOT && branches.has(current.id) &&
            <button type="button" className={action} aria-expanded={expanded.has(current.id)} onClick={() => setExpanded(previous => {
              const next = new Set(previous);
              if (next.has(current.id)) next.delete(current.id);
              else next.add(current.id);
              return next;
            })}><FolderTree size={16} aria-hidden /> {expanded.has(current.id) ? 'طيّ الفروع التابعة' : 'إظهار الفروع التابعة'}</button>}
          {current.kind === 'department' && onEditDepartment && <button type="button" className={action} onClick={() => onEditDepartment(current.entityId)}>
            <Pencil size={16} aria-hidden /> تعديل القسم
          </button>}
          {current.kind === 'station' && onEditStation && <button type="button" className={action} onClick={() => onEditStation(current.entityId)}>
            <Pencil size={16} aria-hidden /> إدارة الموقع
          </button>}
          {current.kind === 'station' && onAddDepartment && <button type="button" className={action} onClick={() => onAddDepartment(current.entityId)}>
            <Plus size={16} aria-hidden /> إضافة قسم للموقع
          </button>}
          {current.kind === 'group' && onManageStations && <button type="button" className={action} onClick={onManageStations}>
            <Network size={16} aria-hidden /> إدارة المحطات والمجموعات
          </button>}
          {membersAvailable && <button type="button" aria-expanded={showEmployees} aria-controls={peopleId} className={action}
            onClick={() => { setShowEmployees(open => !open); setEmployeeQuery(''); }}>
            <Users size={16} aria-hidden /> {showEmployees ? 'إخفاء الموظفين' : 'إظهار الموظفين'}
          </button>}
        </div>
      </div>
      {membersAvailable && showEmployees && <section id={peopleId} aria-label={'موظفو ' + current.label} className="space-y-2 rounded-lg border border-slate-200 p-3">
        <h5 className="text-sm font-bold text-slate-900">الموظفون النشطون · <bdi>{number.format(people.length)}</bdi></h5>
        {people.length > 5 && <input type="search" aria-label="البحث في الموظفين" placeholder="بحث بالاسم أو المحطة أو القسم"
          className={field + ' sm:max-w-sm'} value={employeeQuery} onChange={event => setEmployeeQuery(event.target.value)} maxLength={140} />}
        {visiblePeople.length ? <ul className="max-h-64 divide-y divide-slate-200 overflow-y-auto">
          {visiblePeople.map(person => <li key={person.id} className="grid min-w-0 gap-1 py-2 text-sm sm:grid-cols-2">
            <bdi className="font-semibold text-slate-900 [overflow-wrap:anywhere]">{person.fullName}</bdi>
            <span className="text-xs text-slate-700">{stationNames.get(person.stationId ?? '') ?? 'الإدارة المركزية'} · {departmentNames.get(departmentIdOf(person)) ?? 'بلا قسم إداري'}</span>
          </li>)}
        </ul> : <p className="text-sm text-slate-700">{employeeQuery ? 'لا موظفين يطابقون البحث.' : 'لا موظفين نشطين مسندين إلى هذا العنصر.'}</p>}
      </section>}
    </div>}
    </div>
  </section>;
}
