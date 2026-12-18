import { expect, it } from 'vitest';
import { appendWireScript, prepareWireScript, wireWordCount } from '../../src/shared/wireStoryDraft';

it('proposes an extractive draft near 70 words without inventing or cutting a sentence', () => {
  const paragraph = 'أعلنت البلدية اليوم بدء أعمال الصيانة في ثلاثة شوارع رئيسية، وقالت إن الطرق البديلة ستظل مفتوحة أمام السكان وحافلات النقل العام طوال الأسبوع.';
  const text = Array.from({ length: 5 }, (_, i) => paragraph.replace('اليوم', 'صباح يوم ' + (i + 1))).join(' ');
  const result = prepareWireScript(text);
  expect(text.startsWith(result)).toBe(true);
  expect(wireWordCount(result)).toBeGreaterThanOrEqual(60);
  expect(wireWordCount(result)).toBeLessThanOrEqual(80);
  expect(result.endsWith('.')).toBe(true);
});

it('does not pad a brief, and appends without replacing the editor’s words', () => {
  const brief = 'أعلنت البلدية تأجيل جلسة المجلس.';
  expect(prepareWireScript(brief)).toBe(brief);
  expect(prepareWireScript('   ')).toBe('');
  expect(appendWireScript('النص الذي كتبه المحرر. ', brief)).toBe('النص الذي كتبه المحرر. \n\n' + brief);
});
