import { expect, it } from 'vitest';
import { recentConversation } from '../../src/server/aiWorkspace/localContext';

it('keeps both ends of an oversized reply and its topic within the same disclosure budget', () => {
  const turns = recentConversation([
    { state: 'complete', input: 'قديم', output: 'قديم' },
    { state: 'complete', input: 'حرّر خبر الطقس', output: 'المطر' + '💧'.repeat(6500) + 'الخميس' },
    { state: 'interrupted', input: 'خاص', output: 'غير مكتمل' },
  ]);
  expect(turns.map(x => x.role)).toEqual(['user', 'assistant']);
  expect(turns[0].content).toBe('حرّر خبر الطقس');
  expect(turns[1].content).toMatch(/^المطر.*اختُصر.*الخميس$/s);
  expect(turns[1].content).not.toMatch(/[\uD800-\uDFFF]/u);
  expect(turns.map(x => x.content).join('').length).toBeLessThanOrEqual(8000);
});

it('uses a consecutive window of at most eight completed turns, preserving roles', () => {
  const turns = recentConversation(Array.from({length: 10}, (_, i) => ({
    state: 'complete', input: 'Q' + i, output: 'A' + i,
  })));
  expect(turns).toHaveLength(16);
  expect(turns[0].content).toBe('Q2');
  expect(turns.at(-1)?.content).toBe('A9');
  expect(recentConversation([{ state: 'complete', input: 'س'.repeat(12000), output: 'تم' }])[1].content).toBe('تم');
});
