import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WorkLogPermissionFields } from '../../src/components/users/WorkLogPermissionFields';
import { workLogActions } from '../../src/components/tasks/workLogActions';

it('shows all ten work-log choices and preserves independent role settings', () => {
  const render = (locked: boolean) => renderToStaticMarkup(React.createElement(WorkLogPermissionFields, {
    value: ['news.create', '!workLog.approve', 'workLog.return'], onChange() {}, locked, can: key => key !== 'workLog.approve',
  }));
  const html = render(false);
  expect(html).toContain('صلاحيات سجل العمل');
  expect(html).toContain('حذف الإنجازات المكررة');
  expect(html).toContain('عرض سلة الإنجازات المكررة');
  expect(html).toContain('استعادة الإنجازات المكررة');
  expect(html).toContain('عرض سلة إنجازات العمل');
  expect(html).toContain('استعادة إنجازات العمل');
  expect(html.match(/<select/g)).toHaveLength(10);
  expect(html.match(/selected="">حسب الدور/g)).toHaveLength(8);
  expect(html.match(/selected="">سماح/g)).toHaveLength(1);
  expect(html.match(/selected="">منع/g)).toHaveLength(1);
  expect(render(true)).toContain('disabled=""');
});

it('keeps new general trash view and restoration overrides independent of legacy duplicate grants and deletion', () => {
  const html = renderToStaticMarkup(React.createElement(WorkLogPermissionFields, {
    value: ['workLog.view_trash', '!workLog.restore_trash'],
    onChange() {}, locked: false, can: key => ['tasks.view', 'workLog.view', 'workLog.view_trash'].includes(key),
  }));
  const choice = (label: string) => html.match(new RegExp(label + '<select[^>]*>(.*?)</select>'))?.[1];
  expect(choice('عرض سلة إنجازات العمل')).toContain('selected="">سماح');
  expect(choice('استعادة إنجازات العمل')).toContain('selected="">منع');
  for(const legacy of ['عرض سلة الإنجازات المكررة','استعادة الإنجازات المكررة','حذف الإنجازات المكررة']){
    expect(choice(legacy)).toContain('selected="">حسب الدور');
  }
  const general = workLogActions(key => ['tasks.view','workLog.view','workLog.view_trash'].includes(key));
  expect(general.generalTrash).toBe(true);
  expect(general.duplicateTrash).toBe(false);
  const legacy = workLogActions(key => ['tasks.view','workLog.view','workLog.view_duplicate_trash'].includes(key));
  expect(legacy.generalTrash).toBe(false);
  expect(legacy.duplicateTrash).toBe(true);
  expect(workLogActions(key => key !== 'workLog.view').generalTrash).toBe(false);
  expect(workLogActions(key => key !== 'tasks.view').generalTrash).toBe(false);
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
