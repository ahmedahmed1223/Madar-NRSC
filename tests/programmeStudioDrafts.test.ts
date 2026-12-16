import { describe, expect, it } from 'vitest';
import { mergeProgrammeTaskDrafts, type ProgrammeTaskDraft } from '../src/server/programmeStudioDrafts';
import { programmeStudioSuggestions } from '../src/components/preparation/programmes/programmeStudioSuggestions';
import type { Episode } from '../src/types';

const proposal = { key: 'ep_1:report:seg_2', title: 'إعداد التقرير', detail: 'تحديد اللقطات', department: 'التقارير', source: 'rundown' as const };
const scope = { episodeId: 'ep_1', programId: 'program_1', ownerId: 'user_1', stationId: 'station_1', episodeVersion: 4, updatedAt: '2026-12-11T12:00:00.000Z' };

describe('programme task draft proposals', () => {
  it('saves only two reviewed topics out of four even after repeated confirmation', () => {
    const topics = [1, 2, 3, 4].map(n => ({ id: 'topic_' + n, title: 'محور ' + n }));
    const { productionDrafts } = programmeStudioSuggestions({ id: 'ep_1', topics } as Episode);
    const reviewed = productionDrafts.filter(item => ['ep_1:topic:topic_2', 'ep_1:topic:topic_4'].includes(item.key));
    const first = mergeProgrammeTaskDrafts([], reviewed, scope);
    const saved = mergeProgrammeTaskDrafts(first, reviewed, scope);
    expect(saved.map(item => item.title)).toEqual(['إعداد محور: محور 2', 'إعداد محور: محور 4']);
    expect(topics).toHaveLength(4);
  });
  it('merges idempotently by proposal key and keeps drafts unassigned', () => {
    const first = mergeProgrammeTaskDrafts([], [proposal], scope);
    const repeated = mergeProgrammeTaskDrafts(first, [proposal], { ...scope, updatedAt: '2026-12-11T12:01:00.000Z' });
    expect(first).toHaveLength(1);
    expect(repeated).toHaveLength(1);
    expect(repeated[0].id).toBe(first[0].id);
    expect(repeated[0]).toMatchObject({ status: 'DRAFT', ownerId: 'user_1', episodeId: 'ep_1', episodeVersion: 4 });
    expect(repeated[0]).not.toHaveProperty('assigneeId');
    expect(repeated[0]).not.toHaveProperty('dueDate');
  });

  it('preserves unrelated episode proposals and never merges another owner’s draft', () => {
    const other: ProgrammeTaskDraft = { ...proposal, key: 'ep_1:research', id: 'old-1', episodeId: 'ep_1', programId: 'program_1', ownerId: 'user_1', episodeVersion: 3, status: 'DRAFT', updatedAt: scope.updatedAt };
    const чужой: ProgrammeTaskDraft = { ...proposal, key: 'ep_1:private', id: 'old-2', episodeId: 'ep_1', programId: 'program_1', ownerId: 'user_2', episodeVersion: 3, status: 'DRAFT', updatedAt: scope.updatedAt };
    const result = mergeProgrammeTaskDrafts([other, чужой], [proposal], scope);
    expect(result.map(item => item.key)).toEqual(['ep_1:research', 'ep_1:report:seg_2']);
    expect(result.every(item => item.ownerId === 'user_1')).toBe(true);
  });

  it('uses full stable hashes so long similar proposal IDs do not collide', () => {
    const stem = `ep_1:${'segment'.repeat(17)}:`;
    const rows = mergeProgrammeTaskDrafts([], [
      { ...proposal, key: `${stem}first` },
      { ...proposal, key: `${stem}second` },
    ], scope);
    expect(rows).toHaveLength(2);
    expect(rows[0].id).not.toBe(rows[1].id);
    expect(rows[0].id).toHaveLength(68);
  });
});
