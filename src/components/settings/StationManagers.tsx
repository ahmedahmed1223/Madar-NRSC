import { Users } from 'lucide-react';
import { navigateTo } from '../../services/uiEvents';
import type { User } from '../../types';

type ManagerName = Pick<User, 'id' | 'fullName'>;
type Assignment = { direct: ManagerName[]; general: ManagerName[] };

/** Display honors established user-role assignments, not wider stationScope access via parents, groups or cooperation. */
export function stationManagerAssignments(users: readonly User[]): Map<string, Assignment> {
  const assignments = new Map<string, Assignment>();
  const at = (id: string) => {
    const existing = assignments.get(id);
    if (existing) return existing;
    const next: Assignment = { direct: [], general: [] };
    assignments.set(id, next);
    return next;
  };
  for (const user of users.filter(u => u.isActive !== false && !u.deletedAt).sort((a, b) => a.fullName.localeCompare(b.fullName, 'ar'))) {
    const name = { id: user.id, fullName: user.fullName };
    if (user.stationId && (user.role === 'STATION_MANAGER' || user.role === 'MAIN_STATION_MANAGER')) {
      at(user.stationId).direct.push(name);
    } else if (user.role === 'GENERAL_MANAGER') {
      for (const stationId of new Set(user.managedStationIds ?? [])) at(stationId).general.push(name);
    }
  }
  return assignments;
}

export function StationManagers({ assignment, canManageAccounts }: { assignment?: Assignment; canManageAccounts: boolean }) {
  const names = (users: ManagerName[], label: string) => (
    <ul aria-label={label} className="flex min-w-0 flex-wrap gap-x-4 gap-y-1">
      {users.map(user => <li key={user.id} className="min-w-0 max-w-full text-sm text-slate-800 [overflow-wrap:anywhere]"><bdi>{user.fullName}</bdi></li>)}
    </ul>
  );

  return <div role="group" aria-label="مسؤولو الموقع" className="min-w-0 space-y-2 border-t border-slate-200 pt-3">
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4">
      <p className="flex items-center gap-2 text-sm font-bold text-slate-900"><Users size={16} aria-hidden="true" />مسؤولو الموقع</p>
      {canManageAccounts && <a href="/users"
        onClick={event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          navigateTo.emit('/users');
        }}
        className="inline-flex min-h-11 items-center rounded-sm text-xs font-semibold text-blue-700 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-blue-600">فتح إدارة الحسابات</a>}
    </div>
    {assignment?.direct.length ? names(assignment.direct, 'مديرو الموقع المعيّنون') : (
      <p className="text-sm text-slate-600">لا يوجد مدير موقع معيّن.</p>
    )}
    {!!assignment?.general.length && <div className="space-y-1">
      <p className="text-xs font-semibold text-slate-700">تكليف الإدارة العامة لهذا الموقع</p>
      {names(assignment.general, 'تكليف الإدارة العامة لهذا الموقع')}
    </div>}
  </div>;
}
