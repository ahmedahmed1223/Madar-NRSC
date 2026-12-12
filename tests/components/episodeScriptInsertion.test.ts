import { describe, expect, it } from 'vitest';
import { reviewedScript } from '../../src/components/episodes/EpisodeScriptInsertion';

const original = 'تقديم\r\nالنص\r\nخاتمة';
const start = original.indexOf('النص');
const review = { version: 3, original, start, end: start + 'النص'.length, replace: true,
  paragraphs: ['المقطع الأول', 'المستبعد', 'المقطع الثالث'], chosen: [true, false, true] };

describe('episode presenter script review', () => {
  it('changes only the reviewed Arabic range and keeps selected paragraphs in source order', () => {
    expect(reviewedScript(review)).toBe('تقديم\r\nالمقطع الأول\n\nالمقطع الثالث\r\nخاتمة');
    expect(reviewedScript({ ...review, replace: false })).toBe(original + '\n\nالمقطع الأول\n\nالمقطع الثالث');
    expect(review.original).toBe(original);
  });

  it('never deletes the selection or redirects a bad replacement when there is no valid edit', () => {
    expect(reviewedScript({ ...review, chosen: [false, false, false] })).toBe(original);
    expect(reviewedScript({ ...review, start: -1 })).toBe(original);
    expect(reviewedScript({ ...review, end: original.length + 1 })).toBe(original);
    expect(reviewedScript({ ...review, end: start })).toBe(original);
  });
});
