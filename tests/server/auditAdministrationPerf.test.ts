import { expect, it, vi } from 'vitest';
import { buildAuthContext } from '../../src/server/auth';
import { SyncService } from '../../src/server/sync';
import { createTestServer } from '../helpers';

it('administrative audit reads station/role context only for user changes while retaining the same entries', async () => {
  const fixture = await createTestServer();
  try {
    const { db, config } = fixture;
    const actor = db.getRow('users', 'usr-1')!.d;
    const auth = buildAuthContext(db, actor, 'audit-perf-test');
    const settings = db.getRow('settings', 'singleton')!.d;
    const service = new SyncService(db, config.dataDir);
    const audits = () => db.listCollection('auditLogs').map(row => row.d);
    const read = vi.spyOn(db, 'getRow');
    const settingsReads = () => read.mock.calls.filter(([collection, id]) => collection === 'settings' && id === 'singleton').length;
    try {
      service['auditAdministration']('tasks', null, { id: 'audit-create', title: 'إنشاء مهمة' }, auth);
      service['auditAdministration']('tasks', { id: 'audit-edit', title: 'قديم' }, { id: 'audit-edit', title: 'جديد' }, auth);
      service['auditAdministration']('roles', null, { id: 'audit-role', nameAr: 'دور اختبار', roleCode: 'LAB', permissions: [] }, auth);
      service['auditAdministration']('settings', settings, { ...settings, primaryChannelName: 'تغيير تجريبي' }, auth);
      service['auditAdministration']('broadcastState', { liveLock: false }, { liveLock: true }, auth);
      expect(settingsReads()).toBe(0);
      service['auditAdministration']('users', null, { id: 'audit-user', fullName: 'مستخدم اختبار', email: 'audit@example.test', role: 'JOURNALIST', stationId: 'gaza' }, auth);
      expect(settingsReads()).toBe(1);
      const entries = audits();
      expect(entries).toEqual(expect.arrayContaining([
        expect.objectContaining({ actionType: 'TASK_UPDATE', targetId: 'audit-edit', details: 'تعديل العنوان' }),
        expect.objectContaining({ actionType: 'ROLE_CREATE', targetId: 'audit-role' }),
        expect.objectContaining({ actionType: 'BROADCAST_LOCK', targetId: 'live-lock' }),
        expect.objectContaining({ actionType: 'USER_CREATE', targetId: 'audit-user', details: expect.stringContaining('مستخدم اختبار') }),
      ]));
      expect(entries.some(row => row.targetId === 'audit-create')).toBe(false);
    } finally { read.mockRestore(); }
  } finally { await fixture.close(); }
});
