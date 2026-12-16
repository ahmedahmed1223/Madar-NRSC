import { describe, expect, it } from 'vitest';
import type { Episode } from '../src/types';
import { programmeStudioSuggestions, programmeTaskDraftKey } from '../src/components/preparation/programmes/programmeStudioSuggestions';

const episode = {
  id: 'ep_123', programId: 'program_1', seasonNumber: 1, episodeNumber: 4, title: 'المياه في المدينة', description: 'حلقة عن المياه',
  broadcastDate: '2026-12-12', startTime: '18:00', endTime: '18:30', durationMinutes: 30, studioName: 'A', status: 'PLANNING',
  brief: { idea: 'المياه', angle: 'أثر الانقطاع على السكان', message: 'ما الحل؟' },
  topics: [{ id: 'topic_1', title: 'انقطاع المياه', newsIds: [] }],
  rundown: [
    { id: 'seg_1', title: 'المقدمة', segmentType: 'INTRO', durationSeconds: 60, scriptText: 'نص المقدمة' },
    { id: 'seg_3', title: 'النقاش', segmentType: 'DISCUSSION', topicId: 'topic_1', durationSeconds: 120, scriptText: '' },
    { id: 'seg_2', title: 'التقرير', segmentType: 'REPORT', topicId: 'topic_1', durationSeconds: 600, report: { targetSeconds: 600 } },
  ],
} as unknown as Episode;

describe('programme studio suggestions', () => {
  it('grounds suggestions in episode data and calculates only explicit rundown durations', () => {
    const result = programmeStudioSuggestions(episode);
    expect(result.questions[0].topic).toBe('انقطاع المياه');
    expect(result.productionDrafts.map(item => item.key)).toEqual(['ep_123:topic:topic_1', 'ep_123:research', 'ep_123:report:seg_2', 'ep_123:script:seg_1']);
    expect(result.timing.usedSeconds).toBe(780);
    expect(result.timing.remainingSeconds).toBe(1020);
    expect(result.timing.rows.map(row => row.id)).toEqual(['seg_1', 'seg_3', 'seg_2']);
    expect(result.timing.proposedOrder.map(row => row.id)).toEqual(['seg_1', 'seg_2', 'seg_3']);
    expect(result.timing.proposedOrder[1].reason).toContain('سياقًا');
    expect(episode.rundown?.map(row => row.id)).toEqual(['seg_1', 'seg_3', 'seg_2']);
    expect(result.promo.basis).toContain('سجل الحلقة فقط');
  });

  it('uses visible research count as provenance without inventing claims', () => {
    const result = programmeStudioSuggestions(episode, { articles: [{ id: 'news_1' }, { id: 'news_2' }] } as never);
    expect(result.questions[0].basis).toContain('2 مادة');
    expect(result.promo.basis).toContain('2 مادة');
  });

  it('scopes stable task draft keys by episode and saved revision', () => {
    expect(programmeTaskDraftKey('ep_123', 7, 'report')).toBe('programme-task-draft:ep_123:7:report');
    expect(programmeTaskDraftKey('ep_123', 7, 'report')).not.toBe(programmeTaskDraftKey('ep_456', 7, 'report'));
    expect(programmeTaskDraftKey('ep_123', 7, 'report')).not.toBe(programmeTaskDraftKey('ep_123', 8, 'report'));
  });
});
