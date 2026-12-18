import { afterEach, describe, expect, it, vi } from 'vitest';
import { FULL_DIACRITICS_RULE, runCopilot } from '../../src/server/ai';
import { loadConfig } from '../../src/server/config';
import { buildCopilotRequest } from '../../src/shared/aiReview';

const { geminiGenerate } = vi.hoisted(() => ({ geminiGenerate: vi.fn() }));
vi.mock('@google/genai', async importOriginal => ({
  ...await importOriginal<typeof import('@google/genai')>(),
  GoogleGenAI: class { models = { generateContent: geminiGenerate }; },
}));
afterEach(() => geminiGenerate.mockReset());

const config = () => loadConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'fake-gemini' });

describe('full diacritics for prompter polish', () => {
  it('adds the full-vowelisation rule only when asked', async () => {
    geminiGenerate.mockResolvedValue({ text: JSON.stringify({ paragraphs: ['ذَهَبَ الوَزِيرُ'], breathWarnings: [], diacriticNotes: [] }) });
    await runCopilot(config(), { mode: 'PROMPTER_POLISH', content: '<p>ذهب الوزير</p>', diacritics: 'full' });
    await runCopilot(config(), { mode: 'PROMPTER_POLISH', content: '<p>ذهب الوزير</p>' });
    expect(geminiGenerate.mock.calls[0][0].contents).toContain(FULL_DIACRITICS_RULE);
    expect(geminiGenerate.mock.calls[1][0].contents).not.toContain(FULL_DIACRITICS_RULE);
  });

  it('sends the option from the browser only for prompter polish', () => {
    const base = { provider: 'gemini' as const, localOnly: false, content: 'نص', diacritics: 'full' as const };
    expect(buildCopilotRequest({ ...base, mode: 'PROMPTER_POLISH' })).toMatchObject({ diacritics: 'full' });
    expect(buildCopilotRequest({ ...base, mode: 'PROOFREAD' })).not.toHaveProperty('diacritics');
  });
});
