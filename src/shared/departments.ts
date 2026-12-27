/**
 * Administrative departments of the organisation (غرفة التحرير، الإنتاج، المونتاج…). Users, duty
 * rosters, requests and card steps are routed by these ids. The list lives in the shared settings
 * (`settings.departments`) and is edited by the administrator: departments are added, renamed,
 * placed under a parent department (sub-units), given a head and limited to some stations; a
 * department that is still used is archived, never deleted, and its id never changes.
 *
 * Not to be confused with the news categories («تصنيفات الأخبار»), which classify stories.
 */

import { stationPlacementLabel, type Station } from './stations';
import { isWorkLogStarterFamily, type WorkLogStarterFamily } from './workLogTemplates';

export interface Department {
  id: string;
  name: string;
  /** Archived departments keep their name for history but are not offered in forms. */
  archived?: boolean;
  /** Shared work-log starter family, independent of station and department name. */
  workLogType?: WorkLogStarterFamily;
  /** Optional execution specialty. Does not grant membership or access to a department. */
  requestDeskId?: string;
  /** Missing inherits the global task escalation delay; zero disables it here. */
  taskEscalationMinutes?: number;
  /** Sub-unit of another department (e.g. «المونتاج» under «الإنتاج»). */
  parentId?: string;
  /** Head of the department: follows department work and hears about its requests. */
  headUserId?: string;
  actingHead?: { userId: string; until: string };
  /** Stations that have this department; absent or empty = every station. */
  stationIds?: string[];
  /** Inherited grants and !code denials; archived departments keep their policy. */
  permissionOverrides?: string[];
}

export type DepartmentId = string;

export const ADMINISTRATION_DEPARTMENT = { id: 'administration', name: 'الإدارة' } satisfies Department;

/** Starting list of a new installation (ids are stable: users, rosters and requests point at them). */
export const DEFAULT_DEPARTMENTS: readonly Department[] = [
  { id: 'newsroom', name: 'غرفة التحرير' },
  { id: 'production', name: 'الإنتاج' },
  { id: 'montage', name: 'المونتاج' },
  { id: 'graphics', name: 'الجرافيكس' },
  { id: 'direction', name: 'الإخراج', permissionOverrides: ['onair.control'] },
  { id: 'control', name: 'الكنترول', permissionOverrides: ['onair.control'] },
  { id: 'studio', name: 'الاستديو' },
  { id: 'presenters', name: 'المذيعون' },
  { id: 'field', name: 'المراسلون الميدانيون' },
  { id: 'audio', name: 'الصوت' },
  { id: 'lighting', name: 'الإضاءة' },
  { id: 'archive', name: 'الأرشيف والتوثيق' },
  { id: 'monitoring', name: 'الرصد والمراقبة' },
  { id: 'quality', name: 'الجودة' },
  { id: 'reports', name: 'التقارير' },
  ADMINISTRATION_DEPARTMENT,
];

export const MAX_DEPARTMENTS = 60;
export const MAX_DEPARTMENT_ESCALATION_MINUTES = 43200;
export const isDepartmentEscalationDelay = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_DEPARTMENT_ESCALATION_MINUTES;
const DEPARTMENT_ID = /^[a-zA-Z0-9_-]{1,40}$/;

/** Every known department, archived ones included (names of history). */
const known: Department[] = DEFAULT_DEPARTMENTS.map((d) => ({ ...d }));
/**
 * The departments offered today (archived ones left out). A live array: it follows the settings,
 * so screens that list DEPARTMENTS always show the administrator's current list.
 */
export const DEPARTMENTS: Department[] = known.filter((d) => !d.archived);

export const DEPARTMENT_IDS: readonly string[] = DEFAULT_DEPARTMENTS.map((d) => d.id);
export const REQUEST_DESKS = DEFAULT_DEPARTMENTS.filter(d => !['administration', 'newsroom', 'presenters'].includes(d.id));

/** Departments configured for this deployment (the defaults until an administrator edits them). */
export function departmentsOf(settings: { departments?: Department[] } | null | undefined): Department[] {
  return Array.isArray(settings?.departments) && settings!.departments!.length ? settings!.departments! : DEFAULT_DEPARTMENTS.map((d) => ({ ...d }));
}

/** Makes `list` the current departments (called wherever the settings are read, on the client and the server). */
export function applyDepartments(list: Department[]) {
  known.splice(0, known.length, ...list.map((d) => ({ ...d })));
  DEPARTMENTS.splice(0, DEPARTMENTS.length, ...known.filter((d) => !d.archived));
}

export const applyDepartmentSettings = (settings: { departments?: Department[] } | null | undefined) => applyDepartments(departmentsOf(settings));

/** All known departments, archived included. */
export const allDepartments = (): readonly Department[] => known;

export const isDepartmentId = (v: unknown, list: readonly Department[] = known): boolean => typeof v === 'string' && list.some((d) => d.id === v);

export const departmentName = (id?: string | null, list: readonly Department[] = known) => {
  const d = list.find((x) => x.id === id);
  return d ? (d.archived ? `${d.name} (مؤرشف)` : d.name) : 'غير محدد';
};

/** Inherited station scope. Undefined covers every station; an empty intersection covers none. */
export function departmentStationIds(department: Department, list: readonly Department[]): string[] | undefined {
  let scope: string[] | undefined;
  const seen = new Set<string>();
  let node: Department | undefined = department;
  while (node) {
    if (seen.has(node.id)) return [];
    seen.add(node.id);
    const local = node.stationIds;
    if (local?.length) scope = scope ? scope.filter(id => local.includes(id)) : [...local];
    if (!node.parentId) break;
    const parentId: string = node.parentId;
    node = list.find(item => item.id === parentId);
    if (!node) return [];
  }
  return scope;
}

/** A department assigned to one location supplies the missing station of a legacy profile. */
export function departmentMemberStation(stationId: string | null | undefined, department: Department,
  departments: readonly Department[]): string | undefined {
  if (stationId) return stationId;
  const scope = departmentStationIds(department, departments);
  return scope?.length === 1 ? scope[0] : undefined;
}

/** Active departments a colleague of `stationId` can belong to. */
export function departmentsAtStation(stationId: string | null | undefined, list: readonly Department[] = known): Department[] {
  return list.filter(d => !d.archived && (!stationId || departmentStationIds(d, list)?.includes(stationId) !== false));
}

/** The department's own head, else the nearest head up its parents. */
export function departmentHead(id: string | null | undefined, list: readonly Department[] = known, now = Date.now()): string | undefined {
  const seen = new Set<string>();
  let current = list.find((d) => d.id === id);
  while (current && !seen.has(current.id)) {
    if (current.actingHead && Date.parse(current.actingHead.until) > now) return current.actingHead.userId;
    if (current.headUserId) return current.headUserId;
    seen.add(current.id);
    current = current.parentId ? list.find((d) => d.id === current!.parentId) : undefined;
  }
  return undefined;
}

/** Active departments led directly or through a parent when the child has no head of its own. */
export function departmentsLedBy(userId: string, list: readonly Department[]): Department[] {
  const active = list.filter(department => !department.archived);
  return active.filter(department => departmentHead(department.id, active) === userId);
}

/** Resolve active staff within a head's departments and inherited station restrictions. */
export function departmentWorkScope(headId: string, departments: readonly Department[]) {
  const led = departmentsLedBy(headId, departments);
  const ledById = new Map(led.map(department => [department.id, department]));
  return {
    led,
    departmentFor(user: { departmentId?: string; department?: string; stationId?: string | null; isActive?: boolean; deletedAt?: string | null }) {
      if (user.isActive === false || user.deletedAt) return undefined;
      const id = findDepartmentId(user, departments);
      const department = id ? ledById.get(id) : undefined;
      if (!department) return undefined;
      const scope = departmentStationIds(department, departments);
      const stationId = departmentMemberStation(user.stationId, department, departments);
      if (scope && (!stationId || !scope.includes(stationId))) return undefined;
      return department;
    },
  };
}

/** Sub-units directly under `id` (top-level departments for no id). */
export const departmentChildren = (id: string | undefined, list: readonly Department[] = known) => list.filter((d) => (d.parentId || undefined) === id);

const normalizedName = (name: string) => name.trim().normalize('NFC').toLocaleLowerCase();

export function departmentLocationLabel(d: Department, list: readonly Department[], stations: readonly Station[]): string {
  const scope = departmentStationIds(d, list);
  if (!scope) return 'كل المحطات';
  return scope.map(id => stationPlacementLabel(id, stations)).join('، ') || 'خارج نطاق المحطات';
}

/** Use the effective location and disambiguate matching names within the same location. */
export function departmentOptionLabel(d: Department, list: readonly Department[], stations: readonly Station[], users: readonly { id: string; fullName: string }[]): string {
  const name = normalizedName(d.name);
  const matches = list.filter(other => other.id !== d.id && !other.archived && normalizedName(other.name) === name);
  if (!matches.length && !d.parentId && !d.stationIds?.length) return d.name;

  const location = departmentLocationLabel(d, list, stations);
  const parts = [d.name, location];
  if (matches.some(other => departmentLocationLabel(other, list, stations) === location)) {
    const head = departmentHead(d.id, list);
    const person = users.find(u => u.id === head);
    const supervisor = person?.fullName || (head ? 'رئيس غير ظاهر' : 'بلا رئيس محدد');
    parts.push(supervisor);
  }
  return parts.join(' — ');
}

/** Validation of the departments list in the settings. */
export function departmentsError(value: unknown, ctx: { stationIds?: string[]; userIds?: string[]; previous?: readonly Department[] } = {}): string | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_DEPARTMENTS) return `الأقسام الإدارية: من قسم واحد إلى ${MAX_DEPARTMENTS} قسماً`;
  const ids = new Set<string>();
  for (const d of value) {
    if (!d || typeof d.id !== 'string' || !DEPARTMENT_ID.test(d.id)) return 'معرّف القسم غير صالح';
    if (typeof d.name !== 'string' || !d.name.trim() || d.name.length > 60) return 'اسم القسم مطلوب وبحد أقصى 60 حرفاً';
    if (ids.has(d.id)) return `معرّف القسم مكرر: «${d.name.trim()}»`;
    if (d.archived !== undefined && typeof d.archived !== 'boolean') return 'حالة أرشفة القسم غير صالحة';
    if (d.headUserId !== undefined && d.headUserId !== null && (typeof d.headUserId !== 'string' || (ctx.userIds && !ctx.userIds.includes(d.headUserId)))) return `رئيس قسم «${d.name}» غير موجود`;
    if (d.actingHead !== undefined) {
      const acting = d.actingHead;
      if (!acting || typeof acting.userId !== 'string' || !acting.userId || acting.userId === d.headUserId ||
          (ctx.userIds && !ctx.userIds.includes(acting.userId)) || typeof acting.until !== 'string' ||
          !Number.isFinite(Date.parse(acting.until)) || new Date(acting.until).toISOString() !== acting.until ||
          (Date.parse(acting.until) <= Date.now() && !ctx.previous?.some(old =>
            old.id === d.id && old.actingHead?.userId === acting.userId && old.actingHead?.until === acting.until))) {
        return `اختر بديلاً مختلفًا وموعد انتهاء صالحًا لقسم «${d.name}»`;
      }
    }
    if (d.stationIds !== undefined && (!Array.isArray(d.stationIds) || d.stationIds.some((s: unknown) => typeof s !== 'string' || (ctx.stationIds && !ctx.stationIds.includes(s))))) return `محطات قسم «${d.name}» غير موجودة`;
    if (d.workLogType !== undefined && !isWorkLogStarterFamily(d.workLogType)) return `نوع قسم «${d.name}» غير صالح`;
    if (d.requestDeskId !== undefined && !REQUEST_DESKS.some(desk => desk.id === d.requestDeskId)) return `اختصاص طلبات قسم «${d.name}» غير صالح`;
    if (d.taskEscalationMinutes !== undefined && !isDepartmentEscalationDelay(d.taskEscalationMinutes)) return `مهلة تصعيد قسم «${d.name}» غير صالحة`;
    ids.add(d.id);
  }
  if (!value.some((d) => !d.archived)) return 'يجب أن يبقى قسم نشط واحد على الأقل';
  for (const d of value) {
    if (d.parentId === undefined || d.parentId === null) continue;
    if (typeof d.parentId !== 'string' || !ids.has(d.parentId) || d.parentId === d.id) return `القسم الأعلى لقسم «${d.name}» غير موجود`;
    // No cycles: walking up the parents must end.
    const seen = new Set<string>([d.id]);
    let parent = value.find((x) => x.id === d.parentId);
    while (parent) {
      if (seen.has(parent.id)) return `تسلسل الأقسام دائري عند «${d.name}»`;
      seen.add(parent.id);
      parent = parent.parentId ? value.find((x) => x.id === parent.parentId) : undefined;
    }
  }
  const identities = new Map<string, { head?: string; scope?: string[] }[]>();
  for (const d of value as Department[]) {
    if (d.archived) continue;
    const scope = departmentStationIds(d, value);
    const outside = d.stationIds?.filter(id => !scope?.includes(id));
    if (outside?.length) {
      // Older releases allowed broader declarations. Their effective scope stays restricted
      // while an administrator edits unrelated settings or removes the obsolete declarations.
      const old = ctx.previous?.find(item => item.id === d.id);
      const oldScope = old && departmentStationIds(old, ctx.previous!);
      if (!old || outside.some(id => !old.stationIds?.includes(id) || oldScope?.includes(id) !== false)) {
        return `محطات قسم «${d.name}» يجب أن تقع ضمن محطات القسم الأعلى`;
      }
    }
    const head = departmentHead(d.id, value);
    const name = normalizedName(d.name);
    const others = identities.get(name) || [];
    if (others.some(other => other.head === head && (!other.scope || !scope || scope.some(id => other.scope!.includes(id))))) {
      return `اسم القسم «${d.name.trim()}» مكرر في نطاق المحطة مع رئيس القسم نفسه`;
    }
    others.push({ head, scope });
    identities.set(name, others);
  }
  return null;
}

/** Departments removed from the list while something still points at them (they must be archived instead). */
export function removedDepartmentsInUse(before: Department[], after: Department[], usage: (id: string) => number): { id: string; name: string; uses: number }[] {
  const kept = new Set(after.map((d) => d.id));
  return before.filter((d) => !kept.has(d.id)).map((d) => ({ id: d.id, name: d.name, uses: usage(d.id) })).filter((d) => d.uses > 0);
}

/** Maps the free-text departments used before departments became structured. */
const LEGACY: Record<string, string> = {
  'غرفة الأخبار': 'newsroom',
  'الإدارة العامة والتحرير': 'newsroom',
  'القسم الدولي': 'newsroom',
  'القسم الاقتصادي': 'newsroom',
  'التحقيقات والتقارير الخاصة': 'newsroom',
  'الإنتاج والبرامج': 'production',
  'المذيعين والتقديم': 'presenters',
  'المراسلين الميدانيين': 'field',
  'الوسائط والمكتبة': 'archive',
  'إدارة البث والعمليات': 'control',
};

type DepartmentMember = { departmentId?: string; department?: string; stationId?: string | null };

/** Empty string means a known name has no unique matching desk; it must not route to the default. */
function legacyDepartmentId(user: DepartmentMember | null | undefined, list: readonly Department[]): DepartmentId | undefined {
  const name = user?.department?.trim();
  if (!name) return undefined;
  if (LEGACY[name] && list.some(d => d.id === LEGACY[name])) return LEGACY[name];
  const matches = list.filter(d => normalizedName(d.name) === normalizedName(name));
  if (!matches.length) return undefined;
  const stationId = user?.stationId;
  const candidates = matches.filter(d => !stationId || departmentStationIds(d, list)?.includes(stationId) !== false);
  return candidates.length === 1 ? candidates[0].id : '';
}

/** Resolve explicit or recognized legacy membership, without a default department. */
export function findDepartmentId(user: DepartmentMember | null | undefined, list: readonly Department[] = known): DepartmentId | undefined {
  const id = user?.departmentId || legacyDepartmentId(user, list);
  return list.some(department => department.id === id) ? id : undefined;
}

/** Department of a user record, with the original newsroom fallback for display and routing. */
export function departmentIdOf(user: DepartmentMember | null | undefined, list: readonly Department[] = known): DepartmentId {
  if (user?.departmentId && list.some(d => d.id === user.departmentId)) return user.departmentId;
  return legacyDepartmentId(user, list) ?? 'newsroom';
}

/** Settings-bound department lookup for server/database owners; does not mutate shared module state. */
export function departmentSettingsContext(settings: { departments?: Department[] } | null | undefined) {
  const departments = departmentsOf(settings);
  return {
    departments,
    departmentIdOf: (user: DepartmentMember | null | undefined) => departmentIdOf(user, departments),
    departmentName: (id?: string | null) => {
      const d = departments.find(x => x.id === id);
      return d ? (d.archived ? `${d.name} (مؤرشف)` : d.name) : 'غير محدد';
    },
  };
}
