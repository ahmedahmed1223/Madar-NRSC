import { expect, test } from 'vitest';
import { planFromText, timeline, subtitles, sizes } from '../../src/components/autoGraphics/project';
import { amount, fromBrief, narrative, projectSchema, sample, sceneAt, summary, table } from '../../src/components/autoGraphics/project';

test('Arabic numbers and group separators preserve magnitudes and reject ambiguous input', () => {
  expect(amount('١٬١٢٣٫٥')).toBe(1123.5);
  expect(amount('۱۲۳')).toBe(123);
  for (const s of ['1,00', '-1', '=100', '0x1', '1e9', ' ']) expect(amount(s)).toBeNaN();
});
test('the result and the narration come from the same validated rows, including zero baselines', () => {
  const rows = table([['الاسم', 'القيمة'], ['أمس', '٠'], ['اليوم', '١٠٠']]);
  expect(summary(rows)).toBe('زيادة بمقدار ١٠٠');
  expect(narrative({ ...sample, rows })).toContain(summary(rows));
  expect(summary(sample.rows)).toBe('زيادة ٥٠٪');
  expect(summary([...rows].reverse())).toBe('انخفاض ١٠٠٪');
  expect(summary([rows[0], rows[0]])).toBe('دون تغيير');
});
test('local instructions update the three scenes and do not invent missing numbers', () => {
  const p = fromBrief({ ...sample, prompt: 'قارن «المحطات» خلال ٣٠ ثانية\nأ: ٥\nب: ٨' });
  expect(p).toMatchObject({ duration: 30, title: 'المحطات', sample: false });
  expect(summary(p.rows)).toBe('زيادة ٦٠٪');
  expect([0, 4/15, 11/15, 1].map(sceneAt)).toEqual([0,1,2,2]);
  expect(() => fromBrief({ ...sample, prompt: 'قارن\nأ: ٥' })).toThrow();
  expect(() => fromBrief({ ...sample, prompt: 'قارن في ٢٠٠ ثانية' })).toThrow();
});
test('reject oversized or incomplete sources and discard unexpected project properties', () => {
  expect(() => table(Array(7).fill(['a','1']))).toThrow();
  expect(() => table([['a','1'], ['b','2','3']])).toThrow();
  expect(projectSchema.safeParse({ ...sample, source: ' ' }).success).toBe(false);
  expect(projectSchema.parse({ ...sample, externalUrl: 'https://example.invalid' })).toEqual(sample);
});

test('per-scene duration has no gap or overlap and the same intervals drive subtitles', () => {
  const shots = planFromText('أمس|افتتاح المكتبة\nاليوم|زيارة طلاب المدرسة', 'event');
  const p = projectSchema.parse({ ...sample, shots, duration: 6, aspect: '9:16' });
  expect(sizes[p.aspect!]).toEqual([720,1280]);
  expect(timeline(p).map(s => [s.start,s.end])).toEqual([[0,3],[3,6]]);
  expect(subtitles(p)).toContain('00:00:03,000 --> 00:00:06,000\nاليوم — زيارة طلاب المدرسة');
  expect(projectSchema.safeParse({ ...p, duration: 15 }).success).toBe(false);
  expect(() => planFromText('ط'.repeat(301),'quote')).toThrow();
});
