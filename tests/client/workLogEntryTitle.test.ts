import { expect, it } from 'vitest';
import { workLogEntryTitle } from '../../src/shared/workLogEntryTitle';
import { workLogStarter, type WorkLogTemplate } from '../../src/shared/workLogTemplates';

it('uses the configured title from the saved snapshot and retains legacy titles', () => {
  const templateSnapshot = workLogStarter('newsroom');
  const entry = { templateSnapshot, values: { subject: 'عنوان المادة', result: 'تفاصيل الإنجاز' } };
  expect(workLogEntryTitle(entry)).toBe('تفاصيل الإنجاز');
  expect(workLogEntryTitle({ ...entry, templateSnapshot: { ...templateSnapshot, titleFieldId: 'subject' } })).toBe('عنوان المادة');
  expect(workLogEntryTitle({ ...entry, templateSnapshot: { ...templateSnapshot, titleFieldId: 'missing' } })).toBe('تفاصيل الإنجاز');
});

it('uses the display label for a reference and skips unanswered or manager-only title fields', () => {
  const templateSnapshot: WorkLogTemplate = {
    id: 'f', title: 'نموذج التحرير', reviewRequired: true, titleFieldId: 'material',
    fields: [{ id: 'material', label: 'المادة', kind: 'reference', referenceKind: 'news' },
      { id: 'secret', label: 'مراجعة المشرف', kind: 'text', managerOnly: true }],
  };
  expect(workLogEntryTitle({ templateSnapshot, values: { material: 'news-1' }, referenceLabels: { material: 'المادة المرتبطة' } })).toBe('المادة المرتبطة');
  expect(workLogEntryTitle({ templateSnapshot, values: { material: '@none' } })).toBe('نموذج التحرير');
  expect(workLogEntryTitle({ templateSnapshot: { ...templateSnapshot, titleFieldId: 'secret' }, values: { secret: 'تعليق خاص' } })).toBe('نموذج التحرير');
});
