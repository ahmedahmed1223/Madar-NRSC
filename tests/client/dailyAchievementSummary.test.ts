import { describe, expect, it } from 'vitest';
import { dailyAchievementFacts, dailyAchievementText, type DailyAchievementRow } from '../../src/shared/dailyAchievementSummary';

const day = '2026-12-08';
const staff = 'staff-a';
function task(id: string, stepId?: string, at = '2026-12-08T11:00:00Z'): DailyAchievementRow {
  return {
    key: 'task:' + id, employeeId: staff, workDate: day, title: 'عامل مؤكد ' + id, kind: stepId ? 'productionCard' : 'task', status: 'completed',
    completion: { source: { kind: stepId ? 'productionCard' : 'task', id }, stepId, completedAt: at },
  };
}
function manual(id: string, source?: NonNullable<DailyAchievementRow['entry']>['source']): DailyAchievementRow {
  return {
    key: 'entry:' + id, employeeId: staff, workDate: day, title: 'إنجاز مسجل ' + id, kind: 'manual', status: 'approved',
    entry: { id, source },
  };
}

describe('daily achievement summary facts', () => {
  it('uses only own work on the chosen date that is confirmed according to its source', () => {
    const rows = [task('mine'), { ...task('other'), employeeId: 'staff-b' }, { ...task('older'), workDate: '2026-12-07' },
      { ...task('pending'), status: 'pending' }, { ...manual('returned'), status: 'returned' },
      { ...task('malformed'), completion: undefined }, manual('approved')];
    expect(dailyAchievementFacts(rows, staff, day).map(fact => fact.title)).toEqual(['عامل مؤكد mine', 'إنجاز مسجل approved']);
  });

  it('deduplicates the same event and overlapping manual links, not separate steps or completion events', () => {
    const sourceRows = [task('m1'), { ...task('m1'), key: 'replica-id' }, manual('m1-link', { kind: 'task', id: 'm1' }),
      task('card', 's1'), task('card', 's2'), task('card', 's1', '2026-12-08T12:00:00Z'),
      manual('card-link', { kind: 'productionCard', id: 'card' }), manual('original'), manual('original')];
    const facts = dailyAchievementFacts(sourceRows, staff, day);
    expect(facts).toHaveLength(5);
    expect(facts[0].title).toBe('عامل مؤكد m1');
    expect(new Set(facts.map(fact => fact.key)).size).toBe(5);
    expect(facts.at(-1)?.title).toBe('إنجاز مسجل original');
  });

  it('normalizes text to one line and visibly qualifies an incomplete source page', () => {
    const facts = dailyAchievementFacts([{ ...manual('one'), title: 'عنوان\n بمسافات' }], staff, day);
    const text = dailyAchievementText(facts, day, true);
    expect(text).toContain('• عنوان بمسافات (سجل يدوي)');
    expect(text).toContain('الملخص جزئي');
  });
});
