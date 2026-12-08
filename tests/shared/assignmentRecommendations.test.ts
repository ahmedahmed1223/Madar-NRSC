import { expect, it } from 'vitest';
import { recommendAssignment, type RecommendationCandidate } from '../../src/shared/assignmentRecommendations';
import type { RosterEntry } from '../../src/shared/roster';
import type { TemplateStep } from '../../src/shared/workflowTemplates';

const day = '2026-12-11';
const zone = 'Asia/Gaza';
const at = Date.parse('2026-12-11T23:30:00Z');
const now = Date.parse('2026-12-11T15:00:00Z');
const step: TemplateStep = { id: 'edit', type: 'edit', complexity: 1, rule: { kind: 'ROLE', role: 'JOURNALIST' } };
const actor = (id: string, stationId = 'gaza'): RecommendationCandidate => ({
  id, name: id, stationId, departmentId: 'newsroom', role: 'JOURNALIST', isActive: true, workflowRoles: { news: 'PREPARER' },
});
const shift: RosterEntry = { id: 'one', date: day, stationId: 'gaza', departmentId: 'newsroom', shift: 'NIGHT',
  userId: 'alpha', userName: 'غير معروض', notes: 'private memo' };
const option = { stationId: 'gaza', stations: new Set(['gaza', 'beirut']), track: 'news' as const,
  canReceive: () => true, singleDepartmentStation: () => undefined, roster: [shift], zone, now, at };

it('filters by actual speciality, selected station and approved candidate projection, ranking future overnight work', () => {
  const scoped: RecommendationCandidate[] = [actor('beta'), actor('alpha'), actor('outside', 'beirut'), { ...actor('inactive'), isActive: false },
    { ...actor('specialist'), role: 'MONTAGE', departmentId: 'montage' },
    { ...actor('nobody'), stationId: undefined },
    { ...actor('denied'), workflowRoles: { programmes: 'PREPARER' as const } }];
  const result = recommendAssignment(step, scoped, option);
  expect(result.map(item => [item.id, item.duty])).toEqual([['alpha', 'on'], ['beta', 'unknown']]);
  expect(JSON.stringify(result)).not.toMatch(/private memo|غير معروض|denied|outside/);
  expect(recommendAssignment(step, scoped, { ...option, at: now }).find(item => item.id === 'alpha')?.duty).toBe('off');
  expect(recommendAssignment(step, scoped, { ...option, canReceive: candidate => candidate.id !== 'alpha' })
    .map(item => item.id)).toEqual(['beta']);
});

it('treats an expired or removed delegation as no candidate, and hides unrelated roster scopes', () => {
  const temporary: RecommendationCandidate = { ...actor('temporary'), workflowRoles: {},
    workflowDelegations: { news: { expiresAt: '2026-12-12T05:00:00Z', permissions: ['skipOptionalSteps'] } } };
  const unrelated = { ...shift, userId: 'temporary', stationId: 'beirut' };
  expect(recommendAssignment(step, [temporary], { ...option, roster: [unrelated] })).toMatchObject([{ id: 'temporary', duty: 'unknown' }]);
  expect(recommendAssignment(step, [temporary], { ...option, at: Date.parse('2026-12-12T06:00:00Z') })).toEqual([]);
  expect(recommendAssignment(step, [{ ...temporary, workflowDelegations: {} }], option)).toEqual([]);
  expect(recommendAssignment(step, [actor('alpha')], { ...option, zone: undefined })).toMatchObject([{ id: 'alpha', duty: 'unknown' }]);
});

it('uses the effective role for specialty without treating it as a grant to other workflow tracks', () => {
  const custom = { ...actor('custom'), role: 'REPORTER' as const, effectiveRole: 'JOURNALIST' };
  expect(recommendAssignment(step, [custom], option).map(item => item.id)).toEqual(['custom']);
  const noGrant = { ...actor('masked'), effectiveRole: 'SUPER_ADMIN', workflowRoles: {} };
  expect(recommendAssignment({ ...step, rule: { kind: 'ASK' } }, [noGrant], option)).toEqual([]);
});

it('treats unclassified custom step names as unknown rather than assuming a specialty', () => {
  const customStep: TemplateStep = { ...step, type: 'constructor', rule: { kind: 'ASK' } };
  expect(recommendAssignment(customStep, [actor('alpha')], option)).toEqual([]);
});
