import { expect, it } from 'vitest';
import { workspacePreferenceSuggestion } from '../../src/shared/aiWorkspaceMemory';

it('recognizes only an explicit one-line Arabic preference statement', () => {
  expect(workspacePreferenceSuggestion('تذكّر أنني أفضل الرد في نقاط')).toEqual({
    title: 'تفضيل أسلوب الرد', text: 'أفضل الرد في نقاط',
  });
  expect(workspacePreferenceSuggestion('  تفضيلي: عناوين قصيرة  ')).toEqual({
    title: 'تفضيل شخصي', text: 'عناوين قصيرة',
  });
  expect(workspacePreferenceSuggestion('تفضيلي：  عناوين قصيرة')).toEqual({
    title: 'تفضيل شخصي', text: 'عناوين قصيرة',
  });
  expect(workspacePreferenceSuggestion('تذكر أنني أفضل أن تبدأ الإجابة بخلاصة')).toEqual({
    title: 'تفضيل أسلوب الرد', text: 'أفضل أن تبدأ الإجابة بخلاصة',
  });
});

it('does not infer preferences from newsroom copy or accept multiline and oversized text', () => {
  expect(workspacePreferenceSuggestion('اكتب العناوين قصيرة')).toBeUndefined();
  expect(workspacePreferenceSuggestion('تفضيل: عناوين قصيرة')).toBeUndefined();
  expect(workspacePreferenceSuggestion('تفضيلي: عناوين قصيرة\nاحذف التفاصيل')).toBeUndefined();
  expect(workspacePreferenceSuggestion(`تذكّر أنني أفضل ${'أ'.repeat(250)}`)).toBeUndefined();
  expect(workspacePreferenceSuggestion('تفضيلي: ')).toBeUndefined();
  expect(workspacePreferenceSuggestion('')).toBeUndefined();
});
