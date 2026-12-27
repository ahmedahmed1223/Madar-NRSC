import { expect, it } from 'vitest';
import { POLICIES } from '../../src/server/policy';
import { INITIAL_SETTINGS } from '../../src/services/mockData';

const check = (patch: Record<string, unknown>, allowed = true) => POLICIES.settings({
  auth: { can: () => allowed } as any, collection: 'settings', kind: 'update',
  before: INITIAL_SETTINGS, after: { ...INITIAL_SETTINGS, ...patch },
});
it('accepts valid station and editorial defaults', () => {
  expect(check({ defaultNewsPriority: 'HIGH', breakingDurationHours: 4, colorPalette: 'editorial', uiStyle: 'classic' })).toBeNull();
  expect(check({ uiStyle: 'modern' })).toBeNull();
  expect(check({ uiStyle: 'modern', uiStyleExtension: 'midone' })).toBeNull();
  expect(check({ uiStyle: 'classic', uiStyleExtension: null })).toBeNull();
});
it.each([{ organizationName: ' ' }, { defaultTimezone: 'invalid/zone' },
  { defaultSegmentDurationSeconds: 0 }, { breakingDurationHours: 100 },
  { defaultNewsPriority: 'INVALID' }, { enableAuditLog: false },
  { colorPalette: 'unknown' },
  { uiStyle: 'unknown' }, { uiStyle: 'midone' }, { uiStyleExtension: 'unknown' },
  { moduleAccess: { settings: { mode: 'disabled' } } },
  { moduleAccess: { assignments: { mode: 'selected' } } },
  { moduleAccess: { programmes: { mode: 'selected', roleIds: ['invalid id'] } } },
])('rejects unsafe settings %j', patch => {
  expect(check(patch)).toBeTruthy();
});
it('requires settings permission and forbids deleting settings', () => {
  expect(check({}, false)).toBeTruthy();
  expect(check({ uiStyle: 'modern', uiStyleExtension: 'midone' }, false)).toBeTruthy();
  expect(POLICIES.settings({ auth: { can: () => true } as any, collection: 'settings', kind: 'delete', before: INITIAL_SETTINGS, after: null })).toBeTruthy();
});

it('allows administrators to save calendar preferences without storing a device-specific calendar', () => {
  for (const calendar of ['gregory', 'islamic-umalqura', 'system']) {
    const patch = { dateTime: { calendar, timeBasis: 'station', digits: 'arab' } };
    expect(check(patch)).toBeNull();
    expect(check(patch, false)).toBeTruthy();
  }
  for (const calendar of ['buddhist', 'device', '', null]) expect(check({ dateTime: { calendar } })).toBeTruthy();
});

it('uses system settings authority for department escalation overrides and validates exact minute values', () => {
  const patch = (delay: unknown) => ({ departments: [{ id: 'test-desk', name: 'قسم تجريبي', taskEscalationMinutes: delay }] });
  for (const allowed of [undefined, 0, 45, 43200]) expect(check(patch(allowed))).toBeNull();
  for (const denied of [null, -1, 1.5, '30', 43201, true, {}]) expect(check(patch(denied))).toBeTruthy();
  expect(check(patch(45), false)).toBeTruthy();
});
