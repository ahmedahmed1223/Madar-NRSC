import { expect, it } from 'vitest';
import { workLogActions } from '../../src/components/tasks/workLogActions';

const row = { status: 'pending', own: false, version: 1, canDeleteDuplicate: true } as const;
const approved = { ...row, status: 'approved', canReturnDuplicate: true } as const;

it('requires both account permissions and a server decision for a versioned record of another employee', () => {
  const rights = workLogActions(() => true);
  expect(rights.duplicate(row)).toBe('delete');
  expect(rights.duplicate()).toBeUndefined();
  expect(rights.duplicate({ ...row, own: true })).toBeUndefined();
  expect(rights.duplicate({ ...row, version: undefined })).toBeUndefined();
  expect(rights.duplicate({ ...row, canDeleteDuplicate: undefined })).toBeUndefined();
  for (const deny of ['workLog.view', 'workLog.delete_duplicate']) {
    const denied = workLogActions(permission => permission !== deny);
    expect(denied.duplicate(row)).toBeUndefined();
    expect(denied.duplicate(approved)).toBeUndefined();
  }
});

it('only offers a separate return for approved duplicates and rechecks delete eligibility afterwards', () => {
  const rights = workLogActions(() => true);
  expect(rights.duplicate(approved)).toBe('return');
  expect(workLogActions(permission => permission !== 'workLog.return').duplicate(approved)).toBeUndefined();
  expect(rights.duplicate({ ...approved, canReturnDuplicate: false })).toBeUndefined();
  expect(rights.duplicate({ ...approved, status: 'returned', canDeleteDuplicate: false })).toBeUndefined();
  expect(rights.duplicate({ ...approved, status: 'returned' })).toBe('delete');
});
