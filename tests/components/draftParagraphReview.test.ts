import { describe, expect, it } from 'vitest';
import { reviewedText } from '../../src/components/editor/DraftParagraphReview';

const original = 'البداية نص النهاية';
const review = { original, paragraphs: ['الأول\nتكملة', 'مستبعد', 'الأخير'], chosen: [true, false, true],
  start: original.indexOf('نص'), end: original.indexOf('نص') + 2, replace: true };

describe('plain text review in task and achievement drafts', () => {
  it('uses one line for short achievement fields without losing source order', () => {
    expect(reviewedText({ ...review, singleLine: true })).toBe('البداية الأول تكملة الأخير النهاية');
    expect(reviewedText({ ...review, singleLine: true, replace: false })).toBe(original + ' الأول تكملة الأخير');
  });

  it('preserves paragraphs and line breaks for multiline notes and cannot erase text with no choice', () => {
    expect(reviewedText(review)).toBe('البداية الأول\nتكملة\n\nالأخير النهاية');
    expect(reviewedText({ ...review, chosen: [false, false, false] })).toBe(original);
  });
});
