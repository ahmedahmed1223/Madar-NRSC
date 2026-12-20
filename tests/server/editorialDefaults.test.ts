import { expect, it } from 'vitest';
import { editorialDefaults, fieldBreakingLineError } from '../../src/shared/editorialDefaults';
import { settingsAuditEntries } from '../../src/shared/auditTrail';
import { POLICIES } from '../../src/server/policy';
import { INITIAL_SETTINGS } from '../../src/shared/settings';

const valid = { gaza: { defaultNewsPriority: 'HIGH', editorAssistantEnabled: false },
  beirut: { defaultSegmentDurationSeconds: 45 } } as const;
const settings = { ...INITIAL_SETTINGS, editorAssistantEnabled: true,
  defaultSegmentDurationSeconds: 90, editorialByStation: valid };

function check(editorialByStation: unknown, allowed = true) {
  return POLICIES.settings({
    auth: { can: () => allowed } as any, collection: 'settings', kind: 'update',
    before: INITIAL_SETTINGS, after: { ...settings, editorialByStation },
  });
}

const desk = { deskDutyPolicy: 'auto', deskBackupMinutes: 2, deskChiefMinutes: 5, bulletinReminderMinutes: 0, deskBackupId: '', deskChiefId: '',
  wireSourceMinimum: 3, wireWindowMinutes: 10,
  newsReadiness: 'balanced', urgentReadiness: 'sources', reportReadiness: 'production', studioReadiness: 'balanced',
  editorialLockMode: 'strict', newsApprovalPolicy: 'direct', urgentApprovalException: false };
it('uses one lock mode across the organisation, strict by default and invalid overrides refused', () => {
  expect(editorialDefaults({ ...settings, editorialLockMode: 'warn' }, 'gaza').editorialLockMode).toBe('warn');
  expect(check({ gaza: { editorialLockMode: 'warn' } })).toMatch(/غير معروف/);
});
it('inherits per key, retains false, and removes individual overrides without changing other stations', () => {
  expect(editorialDefaults(settings, 'gaza')).toEqual({ defaultSegmentDurationSeconds: 90, defaultNewsPriority: 'HIGH',
    ...desk, breakingDurationHours: 4, fieldBreakingLineLimit: 0, editorAssistantEnabled: false });
  expect(editorialDefaults(settings, 'beirut')).toEqual({ defaultSegmentDurationSeconds: 45, defaultNewsPriority: 'NORMAL',
    ...desk, breakingDurationHours: 4, fieldBreakingLineLimit: 0, editorAssistantEnabled: true });
  expect(editorialDefaults(settings, 'istanbul')).toEqual(editorialDefaults(settings));
  expect(editorialDefaults({ ...settings, editorialByStation: {} }, 'gaza')).toEqual(editorialDefaults(settings));
  expect(editorialDefaults({})).toEqual({ defaultSegmentDurationSeconds: 180, defaultNewsPriority: 'NORMAL',
    ...desk, breakingDurationHours: 4, fieldBreakingLineLimit: 0, editorAssistantEnabled: true });
});
it('leaves field copy unrestricted by default and supports explicit station limits, including zero', () => {
  const configured = { ...settings, fieldBreakingLineLimit: 400,
    editorialByStation: { gaza: { fieldBreakingLineLimit: 0 }, beirut: { fieldBreakingLineLimit: 50 } } };
  expect(check(configured.editorialByStation)).toBeNull();
  expect(editorialDefaults(configured, 'gaza').fieldBreakingLineLimit).toBe(0);
  expect(editorialDefaults(configured, 'beirut').fieldBreakingLineLimit).toBe(50);
  expect(editorialDefaults(configured, 'istanbul').fieldBreakingLineLimit).toBe(400);
  expect(fieldBreakingLineError('غ'.repeat(950), editorialDefaults().fieldBreakingLineLimit)).toBeNull();
  expect(fieldBreakingLineError('خبر📷', 4)).toBeNull();
  expect(fieldBreakingLineError('غ'.repeat(401), 400)).toContain('400');
  expect(fieldBreakingLineError('  ', 0)).toBeTruthy();
  expect(settingsAuditEntries(settings, configured)[0].details).toContain('حد أحرف سطر العاجل الميداني');
});
it('preserves settings permission and records the exact station and override', () => {
  expect(check(valid)).toBeNull();
  expect(check(valid, false)).toBeTruthy();
  const text = settingsAuditEntries(INITIAL_SETTINGS, settings)[0].details;
  expect(text).toContain('غزة');
  expect(text).toContain('معطّل');
  expect(text).toContain('بيروت');
  expect(text).toContain('45');
  expect(text).not.toContain('إسطنبول');
});
it('enforces the effective field limit in news policy even for an outdated reporter client', () => {
  const result = POLICIES.news({
    auth: { can: () => true, user: { id: 'reporter', stationId: 'gaza' } } as any, collection: 'news', kind: 'create',
    before: null, after: {
      authorId: 'reporter', priority: 'URGENT', status: 'UNDER_REVIEW', breakingRequest: { byId: 'reporter' },
      title: 'اختبار سقف المحطة', summary: 'س'.repeat(201),
    },
    list: name => name === 'settings' ? [{ ...settings, fieldBreakingLineLimit: 500,
      editorialByStation: { gaza: { fieldBreakingLineLimit: 200 } } }] : [],
  });
  expect(result).toContain('200');
});
it.each([null, [], { removed: {} }, { gaza: null }, { gaza: [] }, { gaza: { editorAssistantEnabled: 1 } },
  { gaza: { defaultNewsPriority: 'UNKNOWN' } }, { gaza: { breakingDurationHours: 25 } },
  { gaza: { fieldBreakingLineLimit: -1 } }, { gaza: { fieldBreakingLineLimit: 0.5 } },
  { gaza: { deskDutyPolicy: 'unknown' } }, { gaza: { deskChiefMinutes: 0 } }, { gaza: { deskBackupMinutes: 0.5 } },
  { gaza: { deskBackupId: 'same', deskChiefId: 'same' } },
  { gaza: { deskBackupId: 'b', deskChiefId: 'c', deskChiefMinutes: 1 } },
  { gaza: { defaultSegmentDurationSeconds: 9 } }, { gaza: { organizationName: 'invalid' } },
])('rejects invalid overrides %j', input => expect(check(input)).toBeTruthy());
