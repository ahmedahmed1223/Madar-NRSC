import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WorkLogPermissionFields } from '../../src/components/users/WorkLogPermissionFields';
import { workLogActions } from '../../src/components/tasks/workLogActions';

it('shows all eight work-log choices and preserves independent role settings', () => {
  const render = (locked: boolean) => renderToStaticMarkup(React.createElement(WorkLogPermissionFields, {
    value: ['news.create', '!workLog.approve', 'workLog.return'], onChange() {}, locked, can: key => key !== 'workLog.approve',
  }));
  const html = render(false);
  expect(html).toContain('صلاحيات سجل العمل');
  expect(html).toContain('حذف الإنجازات المكررة');
  expect(html).toContain('عرض سلة الإنجازات المكررة');
  expect(html).toContain('استعادة الإنجازات المكررة');
  expect(html.match(/<select/g)).toHaveLength(8);
  expect(html.match(/selected="">حسب الدور/g)).toHaveLength(6);
  expect(html.match(/selected="">سماح/g)).toHaveLength(1);
  expect(html.match(/selected="">منع/g)).toHaveLength(1);
  expect(render(true)).toContain('disabled=""');
});

it('intersects independent actions with the current row and never grants absent rights', () => {
  const rights = workLogActions(key => key !== 'workLog.approve' && key !== 'workLog.export');
  const row = { status: 'pending', canReview: true, canApprove: true, canReturn: true, canCorrect: true } as const;
  expect(rights.entry(row)).toEqual({ approve: false, return: true, correct: true });
  expect(rights.entry({ ...row, canReturn: false, canCorrect: false })).toEqual({ approve: false, return: false, correct: false });
  expect(rights.entry({ ...row, status: 'approved' }).return).toBe(false);
  expect(rights.export).toBe(false);
  expect(workLogActions(() => true).entry({ status: 'pending', canReview: true })).toEqual({
    approve: false, return: false, correct: false,
  });
  const denied = workLogActions(key => key !== 'workLog.view');
  expect(denied.entry(row)).toEqual({ approve: false, return: false, correct: false });
  expect(denied.export).toBe(false);
});
