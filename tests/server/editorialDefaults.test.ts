import { expect, it } from 'vitest';
import { editorialDefaults } from '../../src/shared/editorialDefaults';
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

it('inherits per key, retains false, and removes individual overrides without changing other stations', () => {
  expect(editorialDefaults(settings, 'gaza')).toEqual({ defaultSegmentDurationSeconds: 90, defaultNewsPriority: 'HIGH',
    breakingDurationHours: 4, editorAssistantEnabled: false });
  expect(editorialDefaults(settings, 'beirut')).toEqual({ defaultSegmentDurationSeconds: 45, defaultNewsPriority: 'NORMAL',
    breakingDurationHours: 4, editorAssistantEnabled: true });
  expect(editorialDefaults(settings, 'istanbul')).toEqual(editorialDefaults(settings));
  expect(editorialDefaults({ ...settings, editorialByStation: {} }, 'gaza')).toEqual(editorialDefaults(settings));
  expect(editorialDefaults({})).toEqual({ defaultSegmentDurationSeconds: 180, defaultNewsPriority: 'NORMAL',
    breakingDurationHours: 4, editorAssistantEnabled: true });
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
it.each([null, [], { removed: {} }, { gaza: null }, { gaza: [] }, { gaza: { editorAssistantEnabled: 1 } },
  { gaza: { defaultNewsPriority: 'UNKNOWN' } }, { gaza: { breakingDurationHours: 25 } },
  { gaza: { defaultSegmentDurationSeconds: 9 } }, { gaza: { organizationName: 'invalid' } },
])('rejects invalid overrides %j', input => expect(check(input)).toBeTruthy());
