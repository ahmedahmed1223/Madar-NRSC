import { expect, it } from 'vitest';
import { mergeProductionItems, requestMatchesProduction, type RelatedProductionItem } from '../../src/shared/productionRelations';
import { workFocusStage } from '../../src/shared/workFocus';

const task: RelatedProductionItem = { ref: {kind: 'tasks', id: 'equal-id'}, title: 'مهمة', path: '/tasks/equal-id', version: 1, relations: ['assigned'] };
it('combines duplicate records and relation labels across pages without merging another record kind', () => {
  const card: RelatedProductionItem = { ref: {kind: 'productionCards', id: 'equal-id'}, title: 'تكليف', path: '/cards/equal-id', version: 1, relations: ['assigned'] };
  const newer: RelatedProductionItem = { ...task, version: 2, title: 'مهمة معدلة', relations: ['depends'] };
  expect(mergeProductionItems([task], [newer, card])).toEqual([
    { ...newer, relations: ['assigned', 'depends'] }, card,
  ]);
  expect(task.title).toBe('مهمة');
});

it('matches a bulletin request only through its actual story and does not confuse an equal episode ID', () => {
  const request = { storyCopy: { bulletinId: 'show', storyId: 'story', revision: 1 }, link: { kind: 'episode' as const, episodeId: 'other', title: '' } };
  expect(requestMatchesProduction(request, 'BULLETIN', 'show', new Set(['story']))).toBe(true);
  expect(requestMatchesProduction(request, 'BULLETIN', 'show', new Set(['other-story']))).toBe(false);
  expect(requestMatchesProduction(request, 'BULLETIN', 'other', new Set(['story']))).toBe(false);
  expect(requestMatchesProduction(request, 'EPISODE', 'other')).toBe(true);
  expect(requestMatchesProduction(request, 'EPISODE', 'show')).toBe(false);
});

it('groups canonical workflow stages without counting editorial approval or a recorded episode as completed', () => {
  expect(workFocusStage({kind: 'news', status: 'APPROVED'})).toBe('approved');
  expect(workFocusStage({kind: 'news', status: 'SCHEDULED'})).toBe('approved');
  expect(workFocusStage({kind: 'news', status: 'UNDER_REVIEW'})).toBe('review');
  expect(workFocusStage({kind: 'episodes', status: 'RECORDED'})).toBe('active');
  expect(workFocusStage({kind: 'workLogEntries', status: 'RECORDED'})).toBe('complete');
  expect(workFocusStage({kind: 'tasks', status: 'BLOCKED'})).toBe('blocked');
  expect(workFocusStage({kind: 'news', status: 'PUBLISHED'})).toBe('complete');
  expect(workFocusStage({kind: 'programs', status: 'CUSTOM'})).toBe('unknown');
});
