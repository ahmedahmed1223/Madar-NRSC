import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import type request from 'supertest';
import { CLOUD_EMBEDDING_DIMS, embedTexts } from '../../src/server/aiEmbeddings';
import { createCloudEvidenceIndex } from '../../src/server/asyncEvidenceIndex';
import { buildAuthContext } from '../../src/server/auth';
import { createTestServer, loginAgent } from '../helpers';

const headers = { 'X-NRCS-Client': 'web' };

let server: Awaited<ReturnType<typeof createTestServer>>;
let reviewer: request.Agent;
let reporter: request.Agent;

beforeAll(async () => {
  server = await createTestServer({ OPENAI_API_KEY: 'fixture-openai-voice-key' });
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', {
    ...settings.d,
    stations: [
      { id: 'st-gaza', name: 'غزة', linkedIds: [] },
      { id: 'st-beirut', name: 'بيروت', linkedIds: [] },
    ],
    moduleAccess: {
      ...settings.d.moduleAccess,
      editorialAi: { mode: 'everyone' },
      aiWorkspace: { mode: 'everyone' },
      news: { mode: 'everyone' },
    },
  }, settings.p, null);

  const editor = db.listCollection('users').find(row => row.d.email === 'editor@akhbar.tv')!;
  db.writeRow('users', editor.id, {
    ...editor.d,
    stationId: 'st-gaza',
    departmentId: 'newsroom',
    customPermissions: ['news.view', 'news.review', 'news.edit_any'],
  }, editor.p, null);

  const jr = db.listCollection('users').find(row => row.d.email === 'journalist@akhbar.tv')!;
  db.writeRow('users', jr.id, {
    ...jr.d,
    stationId: 'st-gaza',
    departmentId: 'newsroom',
    customPermissions: ['news.view', '!news.review', '!news.approve', '!programs.manage', '!audit.view', '!system.settings'],
  }, jr.p, null);

  db.setMeta('aiStudio.editorialGovernance.v1', JSON.stringify({
    revision: 1,
    prompts: [],
    reviews: [],
    exemplars: [
      {
        id: 'ex-approved-1',
        title: 'بيان طوارئ المياه',
        domain: 'news',
        scope: { domain: 'news', stationId: 'st-gaza', departmentId: 'newsroom' },
        material: 'أعلنت بلدية غزة استئناف تشغيل البئر الرئيسي في الحي الشرقي.',
        rationale: 'مثال واضح لخبر خدمي محلي.',
        status: 'approved',
        submittedBy: 'usr-4',
        reviewedBy: 'usr-2',
        reviewNote: '',
        revision: 1,
      },
      {
        id: 'ex-other-station',
        title: 'بيان محطة أخرى',
        domain: 'news',
        scope: { domain: 'news', stationId: 'st-beirut', departmentId: 'newsroom' },
        material: 'مادة تخص محطة بيروت فقط.',
        rationale: 'مثال معزول.',
        status: 'approved',
        submittedBy: 'usr-3',
        reviewedBy: 'usr-1',
        reviewNote: '',
        revision: 1,
      },
    ],
  }));

  reviewer = await loginAgent(server.app, 'editor@akhbar.tv');
  reporter = await loginAgent(server.app, 'journalist@akhbar.tv');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(() => {
  server?.close();
});

it('enforces consent, 5MB limit, and metadata-only audit on cloud voice transcription', async () => {
  const statusRes = await reviewer.get('/api/v1/ai/voice/status').expect(200);
  expect(statusRes.body.data).toMatchObject({
    available: true,
    provider: 'openai',
    consentRequired: true,
  });

  await reviewer.post('/api/v1/ai/voice/transcribe').set({
    ...headers,
    'Content-Type': 'audio/webm',
    'X-Voice-Consent': 'false',
    'X-Voice-Language': 'ar',
  }).send(Buffer.from('audio-fixture-bytes')).expect(400);

  await reviewer.post('/api/v1/ai/voice/transcribe').set({
    ...headers,
    'Content-Type': 'application/json',
  }).send({
    audioBase64: Buffer.from('tiny').toString('base64'),
    mimeType: 'text/plain',
    consentConfirmed: true,
  }).expect(400);

  await reviewer.post('/api/v1/ai/voice/transcribe').set({
    ...headers,
    'Content-Type': 'audio/webm',
    'X-Voice-Consent': 'true',
  }).send(Buffer.alloc(5 * 1024 * 1024 + 16)).expect(413);

  const secretTranscript = 'عاجل استئناف ضخ المياه للمحطة الرئيسية';
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ text: secretTranscript })));

  const okRes = await reviewer.post('/api/v1/ai/voice/transcribe').set({
    ...headers,
    'Content-Type': 'audio/webm',
    'X-Voice-Consent': 'true',
    'X-Voice-Language': 'ar',
  }).send(Buffer.from('valid-webm-audio')).expect(200);

  expect(okRes.body.data).toEqual({
    text: secretTranscript,
    provider: 'openai',
    language: 'ar',
  });

  const logs = server.db.listCollection('auditLogs').map(row => row.d);
  const voiceLog = logs.find(row => row.actionType === 'AI_VOICE_TRANSCRIBE');
  expect(voiceLog).toBeDefined();
  expect(voiceLog?.details).toContain('provider=openai');
  expect(JSON.stringify(logs)).not.toContain(secretTranscript);
});

it('collects feedback aggregates without leakage and executes scoped dual-model A/B comparison', async () => {
  await reporter.post('/api/v1/ai/feedback').set(headers).send({
    feature: 'PROOFREAD', provider: 'openai', model: 'gpt-4o-mini', outcome: 'applied',
  }).expect(200);
  await reviewer.post('/api/v1/ai/feedback').set(headers).send({
    feature: 'PROOFREAD', provider: 'openai', model: 'gpt-4o-mini', outcome: 'edited',
  }).expect(200);
  await reviewer.post('/api/v1/ai/feedback').set(headers).send({
    feature: 'TV_REWRITE', provider: 'gemini', model: 'gemini-2.5-flash', outcome: 'dismissed',
  }).expect(200);

  await reporter.get('/api/v1/ai/quality-metrics').expect(403);
  const metricsRes = await reviewer.get('/api/v1/ai/quality-metrics').expect(200);
  expect(metricsRes.body.data.totals).toEqual({
    applied: 1,
    edited: 1,
    dismissed: 1,
    acceptanceRate: 67,
  });

  await reviewer.post('/api/v1/ai-studio/governance/ab-compare').set(headers).send({
    domain: 'news',
    exemplarId: 'ex-approved-1',
    mode: 'PROOFREAD',
    left: { provider: 'openai', model: 'gpt-4o-mini' },
    right: { provider: 'openai', model: 'gpt-4o' },
    consentConfirmed: false,
  }).expect(400);

  await reviewer.post('/api/v1/ai-studio/governance/ab-compare').set(headers).send({
    domain: 'news',
    exemplarId: 'ex-other-station',
    mode: 'PROOFREAD',
    left: { provider: 'openai', model: 'gpt-4o-mini' },
    right: { provider: 'openai', model: 'gpt-4o' },
    consentConfirmed: true,
  }).expect(404);

  const comparedText = 'نص مدقق لغويا للاختبار دون تسريب.';
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    status: 'completed',
    output: [{
      type: 'message',
      id: 'msg_ab',
      role: 'assistant',
      content: [{
        type: 'output_text',
        annotations: [],
        text: JSON.stringify({ notes: ['ضبط الصياغة'], paragraphs: [comparedText] }),
      }],
    }],
  })));

  const compareRes = await reviewer.post('/api/v1/ai-studio/governance/ab-compare').set(headers).send({
    domain: 'news',
    exemplarId: 'ex-approved-1',
    mode: 'PROOFREAD',
    left: { provider: 'openai', model: 'gpt-4o-mini' },
    right: { provider: 'openai', model: 'gpt-4o' },
    consentConfirmed: true,
  }).expect(200);

  expect(compareRes.body.data.left.model).toBe('gpt-4o-mini');
  expect(compareRes.body.data.right.model).toBe('gpt-4o');
  expect(compareRes.body.data.left.result.polishedContent).toContain(comparedText);

  const logs = server.db.listCollection('auditLogs').map(row => row.d);
  expect(logs.some(row => row.actionType === 'AI_QUALITY_AB_COMPARE')).toBe(true);
  expect(JSON.stringify(logs)).not.toContain(comparedText);
  expect(JSON.stringify(logs)).not.toContain('البئر الرئيسي');
});

it('embeds passages via cloud provider with caching and falls back cleanly on upstream errors', async () => {
  const actor = buildAuthContext(server.db, server.db.getRow('users', 'usr-2')!.d, 'sess-emb');
  const unitAxis = (axis: number) => Array.from({ length: CLOUD_EMBEDDING_DIMS }, (_, i) => (i === axis ? 1 : 0));

  const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { input: string[] };
    return Response.json({
      data: body.input.map((text, index) => ({
        index,
        embedding: text.includes('المياه') ? unitAxis(0) : unitAxis(1),
      })),
    });
  });
  vi.stubGlobal('fetch', fetchMock);

  const direct = await embedTexts(server.db, server.config, () => actor, ['تضخ محطة المياه', 'مهرجان الرياضة']);
  expect(direct).toHaveLength(2);
  expect(direct?.[0]).toHaveLength(CLOUD_EMBEDDING_DIMS);

  const index = createCloudEvidenceIndex(server.db, server.config);
  const signal = new AbortController().signal;
  fetchMock.mockClear();

  const scores1 = await index.scoreFor(() => actor, 'المياه', ['ضخ المياه للمنازل', 'أمسية فنية'], signal);
  expect(scores1[0]).toBeGreaterThan(scores1[1]!);
  expect(fetchMock).toHaveBeenCalledTimes(1);

  const scores2 = await index.scoreFor(() => actor, 'المياه', ['ضخ المياه للمنازل', 'أمسية فنية'], signal);
  expect(scores2).toEqual(scores1);
  expect(fetchMock).toHaveBeenCalledTimes(1);

  vi.stubGlobal('fetch', vi.fn(async () => new Response('upstream error', { status: 503 })));
  expect(await embedTexts(server.db, server.config, () => actor, ['نص فاشل'])).toBeNull();
  await expect(index.scoreFor(() => actor, 'جديد', ['مرشح جديد'], signal)).rejects.toThrow();
});
