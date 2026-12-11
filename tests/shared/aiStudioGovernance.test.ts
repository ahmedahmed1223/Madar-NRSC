import { describe, expect, it } from 'vitest';
import { redactEditorialExcerpt, summarizeQuality, type QualityReview } from '../../src/shared/aiStudioGovernance';

const review = (id: number): QualityReview => ({
  id: `review-${id}`, sampleIds: [`sample-${id}`], sampleSetId: `set-${id}`, domain: 'news',
  evaluation: { runLabel: 'baseline', modelLabel: 'test/synthetic' },
  scope: { domain: 'news', stationId: 'station-a', departmentId: 'desk-a' },
  rubric: { citation: 5, grounding: 4, factualFidelity: 5, arabic: 3, usefulness: 4 },
  note: `individual note ${id}`, reviewedBy: `staff-${id}`, reviewedAt: new Date(0).toISOString(),
});

describe('AI Studio editorial quality governance', () => {
  it('suppresses small groups and publishes rubric averages only at the minimum group size', () => {
    expect(summarizeQuality([review(1), review(1), review(1), review(1), review(1)])).toEqual({ suppressed: true, reviewCount: 5 });
    const aggregate = summarizeQuality([1,2,3,4,5].map(review));
    expect(aggregate).toEqual({ suppressed: false, reviewCount: 5, scores: { citation: 5, grounding: 4, factualFidelity: 5, arabic: 3, usefulness: 4 } });
    expect(JSON.stringify(aggregate)).not.toContain('staff-');
    expect(JSON.stringify(aggregate)).not.toContain('individual note');
  });

  it('redacts contact details in reviewed exemplars before storage', () => {
    expect(redactEditorialExcerpt('تواصل reporter@example.com أو +970 599 123 456، الجهاز 192.168.1.4'))
      .toBe('تواصل [بريد محجوب] أو [رقم محجوب]، الجهاز [عنوان محجوب]');
  });
});
