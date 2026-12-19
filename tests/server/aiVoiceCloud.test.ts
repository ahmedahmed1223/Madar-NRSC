import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const headers = { 'X-NRCS-Client': 'web' };
const servers: Array<Awaited<ReturnType<typeof createTestServer>>> = [];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  while (servers.length) {
    servers.pop()?.close();
  }
});

describe('cloud voice dictation fixes', () => {
  it('returns an explicit reason when no voice provider is configured', async () => {
    const server = await createTestServer();
    servers.push(server);
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');

    const res = await admin.get('/api/v1/ai/voice/status').expect(200);
    expect(res.body.data).toMatchObject({
      available: false,
      provider: null,
      consentRequired: false,
    });
    expect(typeof res.body.data.reason).toBe('string');
    expect(res.body.data.reason.length).toBeGreaterThan(0);
  });

  it('normalizes Gemini models, filters thought parts, maps container MIMEs, respects defaultAiProvider, and ignores missing client requestKey', async () => {
    const server = await createTestServer({
      OPENAI_API_KEY: 'fixture-openai-key',
      GEMINI_API_KEY: 'fixture-gemini-key',
      GEMINI_MODEL: 'models/gemini-2.5-flash',
      AI_DEFAULT_PROVIDER: 'gemini',
    });
    servers.push(server);
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');

    const status = await admin.get('/api/v1/ai/voice/status').expect(200);
    expect(status.body.data).toMatchObject({
      available: true,
      provider: 'gemini',
      consentRequired: true,
    });
    expect(status.body.data.reason).toBeUndefined();

    const seenRequests: Array<{ url: string; body: any }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenRequests.push({
        url: String(input),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return Response.json({
        candidates: [{
          content: {
            parts: [
              { text: 'internal reasoning', thought: true },
              { text: 'نشرة الأخبار المسائية' },
            ],
          },
        }],
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 12, totalTokenCount: 132 },
      });
    }));

    const m4aRes = await admin.post('/api/v1/ai/voice/transcribe').set({
      ...headers,
      'Content-Type': 'audio/m4a',
      'X-Voice-Consent': 'true',
      'X-Voice-Language': 'ar',
    }).send(Buffer.from('synthetic-m4a-bytes')).expect(200);

    expect(m4aRes.body.data).toEqual({
      text: 'نشرة الأخبار المسائية',
      provider: 'gemini',
      language: 'ar',
    });
    expect(seenRequests[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(seenRequests[0]!.body.contents[0].parts[1].inlineData.mimeType).toBe('audio/mp4');

    const webmRes = await admin.post('/api/v1/ai/voice/transcribe').set({
      ...headers,
      'Content-Type': 'video/webm;codecs=vp8,opus',
      'X-Voice-Mime': 'video/webm',
      'X-Voice-Consent': 'true',
      'X-Voice-Language': 'ar',
    }).send(Buffer.from('synthetic-video-webm-audio')).expect(200);

    expect(webmRes.body.data.text).toBe('نشرة الأخبار المسائية');
    expect(seenRequests[1]!.body.contents[0].parts[1].inlineData.mimeType).toBe('audio/webm');

    const aacRes = await admin.post('/api/v1/ai/voice/transcribe').set({
      ...headers,
      'Content-Type': 'audio/aac',
      'X-Voice-Consent': 'true',
      'X-Voice-Language': 'en',
    }).send(Buffer.from('synthetic-aac-audio')).expect(200);

    expect(aacRes.body.data.language).toBe('en');
    expect(seenRequests[2]!.body.contents[0].parts[1].inlineData.mimeType).toBe('audio/aac');
  });

  it('prefers a provider with an active cost tariff when monetary cost verification is enabled', async () => {
    const now = Date.now();
    const server = await createTestServer({
      OPENAI_API_KEY: 'fixture-openai-key',
      GEMINI_API_KEY: 'fixture-gemini-key',
      GEMINI_MODEL: 'gemini-2.5-flash',
      AI_DEFAULT_PROVIDER: 'openai',
      AI_REQUIRE_KNOWN_ATTEMPT_COST: 'true',
      AI_USAGE_TEXT_TARIFFS: JSON.stringify([{
        provider: 'gemini',
        modelId: 'gemini-2.5-flash',
        currency: 'USD',
        priceRef: 'gemini-voice-test',
        pricedAt: new Date(now - 60_000).toISOString(),
        validUntil: new Date(now + 3_600_000).toISOString(),
        inputPerMillion: '0.10',
        outputPerMillion: '0.40',
        maxChargePerAttempt: '0.02',
      }]),
    });
    servers.push(server);
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');

    const status = await admin.get('/api/v1/ai/voice/status').expect(200);
    expect(status.body.data).toMatchObject({
      available: true,
      provider: 'gemini',
      consentRequired: true,
    });
  });
});
