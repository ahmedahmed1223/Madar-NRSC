import { expect, it } from 'vitest';
import { recordStepWeights, stepPoints, type CardStep } from '../../src/shared/productionCards';
import { departmentHead, departmentsError } from '../../src/shared/departments';
import { settingsAuditEntries } from '../../src/shared/auditTrail';
import { bulletinTypeSettingsError } from '../../src/shared/bulletins';
import { storyFlagError, storyFlagName } from '../../src/shared/storyFlags';
import { categoryBranchIds, categoryParentError, resolveCategoryId } from '../../src/shared/newsCategories';
import { filterNewsList, type NewsListQuery } from '../../src/shared/newsListQuery';
import type { NewsItem } from '../../src/types';
import { workflowTrial } from '../../src/shared/workflowTrial';

it('replays two returns to montage without mutating the published steps', () => {
  const steps = [{ id: 'montage' }, { id: 'review' }];
  const cycle = [{ stepId: 'montage', action: 'نجاح' }, { stepId: 'review', action: 'رفض' }, { stepId: 'montage', action: 'إعادة للعمل' }] as const;
  const result = workflowTrial(steps, [...cycle, ...cycle]);
  expect(result.ready('montage')).toBe(true);
  expect(result.ready('review')).toBe(false);
  expect(result.outcomes.has('review')).toBe(false);
  expect(steps).toEqual([{ id: 'montage' }, { id: 'review' }]);
});

it('keeps completed points at their former weight through two changes and ignores client history', () => {
  const type = { id: 'edit', name: 'تحرير', weight: 2 };
  const first = recordStepWeights([type], [{ ...type, weight: 3, pastWeights: [{ weight: 10, until: '2100' }] }], '2026-03-01T00:00:00Z');
  const types = recordStepWeights(first, [{ ...type, weight: 5 }], '2026-05-01T00:00:00Z');
  const step = { type: type.id, status: 'DONE', complexity: 2, doneAt: '2026-01-01' } as CardStep;
  expect(stepPoints(step, types)).toBe(4);
  expect(stepPoints({ ...step, doneAt: '2026-04-01' }, types)).toBe(6);
  expect(stepPoints({ ...step, status: 'TODO' }, types)).toBe(10);
});

it('expires temporary leadership including inherited scope and preserves an audit record', () => {
  const until = '2099-01-01T00:00:00.000Z';
  const old = { id: 'newsroom', name: 'التحرير', headUserId: 'original' };
  const next = { ...old, actingHead: { userId: 'deputy', until } };
  const departments = [next, { id: 'desk', name: 'الديسك', parentId: old.id }];
  expect(departmentHead('desk', departments, Date.parse(until) - 1)).toBe('deputy');
  expect(departmentHead('desk', departments, Date.parse(until))).toBe('original');
  expect(departmentsError(departments, { userIds: ['original'] })).toBeTruthy();
  expect(departmentsError(departments, { userIds: ['original', 'deputy'] })).toBeNull();
  expect(JSON.stringify(settingsAuditEntries({ departments: [old] }, { departments }))).toContain('deputy');
});

it('offers an active alternative while retaining historical flag labels', () => {
  const old = { id: 'bflag-video', name: 'تحتاج فيديو', archived: true, replacementId: 'bflag-footage' };
  const next = { id: 'bflag-footage', name: 'تنتظر الصورة' };
  const settings = { bulletinStoryFlags: [old, next] };
  expect(bulletinTypeSettingsError(settings)).toBeNull();
  expect(bulletinTypeSettingsError({ bulletinStoryFlags: [old] })).toBeTruthy();
  expect(storyFlagName(settings, old.id)).toBe(old.name);
  expect(storyFlagError(settings, old.id, old.id)).toBeNull();
  expect(storyFlagError(settings, old.id)).toBeTruthy();
});

it('groups ten records once, keeps the previous name searchable and undoes without modifying news', () => {
  const categories = [{ id: 'a', nameAr: 'نقل' }, { id: 'b', nameAr: 'مواصلات' }];
  const merged = [{ ...categories[0], mergedIntoId: 'b' }, categories[1]];
  const items = Array.from({ length: 10 }, (_, i) => ({ id: String(i), categoryId: i < 4 ? 'a' : 'b' } as NewsItem));
  const query = { items, categories: merged, categoryIds: categoryBranchIds(merged, 'b'), searchQuery: 'نقل',
    tab: 'ALL', selectedPriority: 'ALL', selectedSource: 'ALL', authorId: 'ALL' } as NewsListQuery;
  expect(filterNewsList(query)).toHaveLength(10);
  expect(resolveCategoryId(merged, 'نقل')).toBe('b');
  expect(categoryParentError({ ...categories[1], mergedIntoId: 'a' }, merged)).toBeTruthy();
  expect(filterNewsList({ ...query, categories, categoryIds: categoryBranchIds(categories, 'b'), searchQuery: '' })).toHaveLength(6);
  expect(items.filter(row => row.categoryId === 'a')).toHaveLength(4);
});
