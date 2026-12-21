import { describe, expect, it } from 'vitest';
import { commandsFor, fieldKeywords, fieldParagraphs, fieldRequest, fieldSuggestions, inspectFieldText } from '../../src/shared/aiFieldCommands';

const news = { title: 'عنوان', summary: 'ملخص', content: '<p>وقائع الخبر</p>' };

describe('contextual field commands', () => {
  it('offers only commands with a local editor target', () => {
    expect(commandsFor('question', false)).toEqual(['/أسئلة-ضيف']);
    expect(commandsFor('story', false)).toEqual(['/مقدمة-مذيع', '/اختصار-للهواء', '/عناوين', '/ملخص']);
    expect(commandsFor('story', true)).toContain('/كايران');
    expect(commandsFor('news', true)).toContain('/عاجل');
    expect(commandsFor('news', true)).not.toContain('/أسئلة-ضيف');
  });

  it('keeps the provider, local-only switch, duration and input boundaries of the gateway', () => {
    expect(fieldRequest('/ملخص', 'openai', true, news, 30)).toBeNull();
    expect(fieldRequest('/ملخص', '', false, news, 30)).toBeNull();
    expect(fieldRequest('/اختصار-للهواء', 'openai', false, news, 301)).toBeNull();
    expect(fieldRequest('/اختصار-للهواء', 'openai', false, news, 37)).toMatchObject({
      mode: 'BROADCAST_FORMAT', targetSeconds: 37, provider: 'openai', content: 'وقائع الخبر', formatCode: 'VO',
    });
    expect(fieldRequest('/عناوين', 'openai', false, news, 30)).not.toHaveProperty('content');
    expect(fieldRequest('/أسئلة-ضيف', 'openai', false, { title: 'الحلقة', content: 'المحور', summary: 'خاص' }, 30))
      .toEqual({ mode: 'QUESTIONS', title: 'الحلقة', content: 'المحور', provider: 'openai' });
  });

  it('uses only the requested response field and never truncates an oversized breaking line', () => {
    const result = { type: 'LOWER_THIRDS', topicStraps: [{ headline: 'شارة' }], breakingTicker: 'خ'.repeat(91) } as const;
    expect(fieldSuggestions('/كايران', { ...result, topicStraps: [...result.topicStraps] })).toEqual(['شارة']);
    expect(fieldSuggestions('/عاجل', { ...result, topicStraps: [] })).toEqual([result.breakingTicker]);
    expect(fieldSuggestions('/عناوين', { ...result, topicStraps: [] })).toEqual([]);
    expect(inspectFieldText('/عاجل', result.breakingTicker).error).toContain('90');
    expect(inspectFieldText('/عاجل', 'خ'.repeat(90)).error).toBe('');
    expect(inspectFieldText('/عاجل', 'عنوان\nآخر').error).toBeTruthy();
    expect(inspectFieldText('/كايران', 'شعار] [CG_BREAKING').error).toBeTruthy();
  });

  it('calculates metrics after editing and keeps proposed markup inert', () => {
    expect(inspectFieldText('/ملخص', 'قراءة الخبر\nمن المصدر', 120)).toMatchObject({ words: 4, seconds: 2, error: '' });
    expect(inspectFieldText('/ملخص', 'سطر واحد').error).toBeTruthy();
    expect(fieldKeywords('مدار، غزة، مدار, الخبر')).toEqual(['مدار', 'غزة', 'الخبر']);
    expect(fieldParagraphs('خبر\n<video> &')).toBe('<p>خبر</p><p>&lt;video&gt; &amp;</p>');
  });
});
