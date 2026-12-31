import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkLogDuplicateAction } from '../../src/components/tasks/WorkLogDuplicateAction';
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

it('renders a labelled compact trash icon with full touch target, and preserves the distinct return step', () => {
  const icon = renderToStaticMarkup(createElement(WorkLogDuplicateAction,{action:'delete',disabled:false,onRequest:()=>{}}));
  expect(icon).toContain('aria-label="حذف التكرار"');
  expect(icon).toContain('title="حذف التكرار"');
  expect(icon).toContain('min-h-11 min-w-11');
  expect(icon).toContain('<svg');
  expect(icon).toContain('aria-hidden="true"');
  expect(icon).not.toContain('>حذف التكرار<');
  const disabled = renderToStaticMarkup(createElement(WorkLogDuplicateAction,{action:'delete',disabled:true,onRequest:()=>{}}));
  expect(disabled).toContain('disabled=""');
  const reopen = renderToStaticMarkup(createElement(WorkLogDuplicateAction,{action:'return',disabled:false,onRequest:()=>{}}));
  expect(reopen).toContain('>إرجاع قبل الحذف<');
  expect(reopen).not.toContain('<svg');
});

it('requires an explicit duplicate-trash view grant independently of remove or restore authority', () => {
  const grants = new Set(['tasks.view','workLog.view','workLog.view_duplicate_trash']);
  const rights = workLogActions(code => grants.has(code));
  expect(rights.duplicateTrash).toBe(true);
  expect(rights.duplicate(row)).toBeUndefined();
  for (const missing of grants) expect(workLogActions(code => grants.has(code) && code !== missing).duplicateTrash).toBe(false);
  expect(workLogActions(code => code==='workLog.delete_duplicate' || code==='workLog.restore_duplicate').duplicateTrash).toBe(false);
});
