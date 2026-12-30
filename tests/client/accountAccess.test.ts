import { describe, expect, it } from 'vitest';
import { accountAccessConflict, accountAccessKey } from '../../src/components/users/accountAccess';
import type { User } from '../../src/types';

const opened: User = {
  id: 'observer', role: 'JOURNALIST', isActive: true, fullName: 'موظف تجريبي',
  email: 'observer@example.test', avatarUrl: '', jobTitle: 'متابعة',
  departmentId: 'hr', department: 'شؤون الموظفين', stationId: 'gaza',
  customPermissions: ['tasks.view', 'workLog.view'], createdAt: '2026-01-01',
};

describe('editing a profile while its oversight dialog is open', () => {
  it('rejects an obsolete profile even when the local edit only changed the name', () => {
    for (const change of [
      { stationId: 'beirut' }, { departmentId: 'news' }, { isActive: false },
      { role: 'VIEWER' }, { customRoleId: 'new-role' }, { stationScopeIds: [] },
      { managedStationIds: ['istanbul'] }, { managedGroupIds: ['regional'] },
      { customPermissions: ['tasks.view', '!workLog.view'] }, { deletedAt: '2026-02-01' },
    ] satisfies Partial<User>[]) {
      const synced = { ...opened, ...change };
      expect(accountAccessConflict(opened, synced)).toBe(true);
      expect(accountAccessKey(synced)).not.toBe(accountAccessKey(opened));
    }
    expect(accountAccessConflict(opened, undefined)).toBe(true);
  });

  it('detects department moves on legacy accounts without a department id', () => {
    const old = { ...opened, departmentId: undefined };
    expect(accountAccessConflict(old, { ...old, department: 'المونتاج' })).toBe(true);
  });

  it('does not treat a login, alias or reordered permissions as a membership change', () => {
    const current = { ...opened, lastLogin: '2026-02-01', department: 'الموارد البشرية',
      customPermissions: ['workLog.view', 'tasks.view', 'tasks.view'], stationScopeIds: null };
    expect(accountAccessConflict(opened, current)).toBe(false);
    expect(accountAccessKey(current)).toBe(accountAccessKey(opened));
  });
});
