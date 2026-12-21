import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AiPointCapsule } from '../../src/components/aiWorkspace/AiPointCapsule';
import { AiFeaturePolicyFields } from '../../src/components/settings/AiFeaturePolicyFields';

it('distinguishes an unavailable balance, an uncapped month and a daily cap with its reset', () => {
  const html = renderToStaticMarkup(createElement(AiPointCapsule, { points: {
    daily: { used: 11, remaining: 9, limit: 20, resetsAt: '2027-01-16T00:00:00.000Z' },
    monthly: { used: 87, remaining: null, limit: null, resetsAt: '2027-02-01T00:00:00.000Z' },
  } }));
  expect(html).toContain('2027-01-16T00:00:00.000Z');
  expect(html).toContain('2027-02-01T00:00:00.000Z');
  expect(html).toContain('87');
  expect(html.match(/<progress/g)).toHaveLength(1);
  expect(html).toContain('value="11"');
  expect(html).toContain('max="20"');
  expect(renderToStaticMarkup(createElement(AiPointCapsule, { points: null }))).toContain('تعذّر');
  expect(renderToStaticMarkup(createElement(AiPointCapsule, { points: undefined }))).toBe('');
});

it('renders independently selected assistant, voice and browser settings without requesting a provider', () => {
  const html = renderToStaticMarkup(createElement(AiFeaturePolicyFields, {
    routes: { assistant: { provider: 'openrouter', model: 'openrouter/auto' },
      transcription: { provider: 'gemini', model: 'gemini-test' }, speech: null },
    models: { openrouter: 'openrouter/free', gemini: 'gemini-flash', openai: 'gpt', anthropic: 'claude-test',
      ollama: 'gemma4', custom: 'custom', deepseek: 'deepseek-flash' },
    enabledProviders: { openrouter: true, gemini: true, openai: true, anthropic: false, deepseek: false, ollama: false, custom: false },
    onChange: () => { throw Error('render should not mutate preferences'); },
  }));
  expect(html).toContain('value="openrouter/auto"');
  expect(html).toContain('value="gemini-test"');
  expect(html).toContain('صوت المتصفح');
});
