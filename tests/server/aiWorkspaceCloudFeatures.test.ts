import { randomUUID } from 'node:crypto';
import type request from 'supertest';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { resolveActiveRecordContext } from '../../src/server/aiWorkspace/activeRecordContext';
import { hydrateAgentToolContext } from '../../src/server/aiWorkspace/agentTools';
import { buildAuthContext } from '../../src/server/auth';
import { AGENT_CHAIN_TEMPLATES, stagePrompt } from '../../src/shared/aiWorkspaceAgentRuns';
import { createTestServer, loginAgent } from '../helpers';

const headers = { 'X-NRCS-Client': 'web' };

let server: Awaited<ReturnType<typeof createTestServer>>;
let admin: request.Agent;
let member: request.Agent;
let outsider: request.Agent;

beforeAll(async () => {
  server = await createTestServer({ OPENAI_API_KEY: 'fixture-openai-cloud-key' });
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', {
    ...settings.d,
    stations: [
      { id: 'st-1', name: 'المحطة الرئيسية', linkedIds: [] },
      { id: 'st-2', name: 'محطة ثانية', linkedIds: [] },
    ],
    moduleAccess: {
      ...settings.d.moduleAccess,
      aiWorkspace: { mode: 'everyone' },
      editorialAi: { mode: 'everyone' },
      news: { mode: 'everyone' },
      bulletins: { mode: 'everyone' },
      tasks: { mode: 'everyone' },
    },
  }, settings.p, null);

  for (const [email, stationId] of [['admin@akhbar.tv', 'st-1'], ['editor@akhbar.tv', 'st-1'], ['producer@akhbar.tv', 'st-2']] as const) {
    const user = db.listCollection('users').find(row => row.d.email === email)!;
    db.writeRow('users', user.id, {
      ...user.d,
      stationId,
      departmentId: 'newsroom',
      ...(email === 'editor@akhbar.tv' ? { customPermissions: ['news.view', 'bulletins.view', 'tasks.view'] } : {}),
    }, user.p, null);
  }

  db.setMeta('integrations.aiWorkspace.localPolicy.v1', JSON.stringify({
    revision: randomUUID(),
    values: {
      enabled: false,
      allowedModels: [],
      defaultModel: null,
      remote: {
        routes: [{ provider: 'openai', model: 'gpt-4o-mini' }],
        allowContext: true,
      },
    },
  }));

  db.writeRow('news', 'news-safe', {
    id: 'news-safe',
    title: 'تغطية مؤتمر المناخ في القاهرة',
    summary: 'ملخص آمن لمؤتمر المناخ',
    content: '<p>تفاصيل افتتاح الجلسات الرئيسية اليوم.</p>',
    status: 'APPROVED',
    stationId: 'st-1',
  }, 0, null);
  db.writeRow('news', 'news-sensitive', {
    id: 'news-sensitive',
    title: 'مسودة حساسة للغاية',
    summary: 'سرية داخلية',
    status: 'APPROVED',
    stationId: 'st-1',
    isSensitive: true,
  }, 0, null);
  db.writeRow('news', 'news-embargoed', {
    id: 'news-embargoed',
    title: 'خبر تحت حظر النشر',
    summary: 'محظور النشر حاليا',
    status: 'APPROVED',
    stationId: 'st-1',
    embargoUntil: '2099-01-01T00:00:00Z',
  }, 0, null);
  db.writeRow('news', 'news-other-station', {
    id: 'news-other-station',
    title: 'خبر محطة أخرى',
    summary: 'غير مرئي للمحطة الأولى',
    status: 'APPROVED',
    stationId: 'st-2',
  }, 0, null);
  db.writeRow('bulletins', 'bul-1', {
    id: 'bul-1',
    title: 'نشرة أخبار المساء',
    airDate: '2026-12-13',
    airTime: '20:00',
    targetDuration: 900,
    stationId: 'st-1',
    stories: [{ id: 'bs-1', title: 'فقرة الاقتصاد', durationSeconds: 120, status: 'DRAFT' }],
  }, 0, null);

  admin = await loginAgent(server.app, 'admin@akhbar.tv');
  member = await loginAgent(server.app, 'editor@akhbar.tv');
  outsider = await loginAgent(server.app, 'producer@akhbar.tv');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(() => {
  server?.close();
});

it('supports cloud AgentRuns review -> disclosure -> SSE generate and project-shared view isolation', async () => {
  const genAvail = await admin.get('/api/v1/ai-workspace/generation').expect(200);
  expect(genAvail.body.data.enabled).toBe(true);
  expect(genAvail.body.data.remoteContext).toBe(true);
  expect(genAvail.body.data.remoteRoutes).toEqual([{ provider: 'openai', model: 'gpt-4o-mini' }]);

  const editorRow = server.db.listCollection('users').find(row => row.d.email === 'editor@akhbar.tv')!;
  const deputyRow = server.db.listCollection('users').find(row => row.d.email === 'journalist@akhbar.tv')!;
  server.db.writeRow('users', deputyRow.id, {
    ...deputyRow.d, stationId: editorRow.d.stationId, departmentId: editorRow.d.departmentId,
    role: editorRow.d.role, roleId: editorRow.d.roleId, customPermissions: editorRow.d.customPermissions,
  }, deputyRow.p, null);
  const deputy = await loginAgent(server.app, 'journalist@akhbar.tv');
  const projectReqId = randomUUID();
  const projectRes = await admin.post('/api/v1/ai-workspace/projects').set(headers).send({
    requestId: projectReqId,
    title: 'مشروع تغطية المناخ المشترك',
    description: 'مساحة عمل مشتركة للتغطية',
    scope: 'SHARED',
  }).expect(201);
  const projectId = projectRes.body.data.id as string;

  await admin.put(`/api/v1/ai-workspace/projects/${projectId}/members`).set(headers).send({
    version: projectRes.body.data.version,
    members: [{ userId: editorRow.id, role: 'EDITOR' }, { userId: deputyRow.id, role: 'EDITOR' }],
  }).expect(200);

  const template = AGENT_CHAIN_TEMPLATES[0]!;
  const runId = randomUUID();
  await admin.post('/api/v1/ai-workspace/agent-runs').set(headers).send({
    id: runId,
    task: 'تحضير تغطية المناخ عبر المسار السحابي',
    agents: [...template.agents],
    suggestions: true,
    attemptLimit: 2,
    projectId,
  }).expect(201);

  const activeRun = (await admin.post(`/api/v1/ai-workspace/agent-runs/${runId}`).set(headers).send({
    revision: 1,
    action: 'confirm',
  }).expect(200)).body.data;
  expect(activeRun.phase).toBe('active');

  const requestKey = `${Date.now()}.${randomUUID()}`;
  const reviewBody = {
    model: 'gpt-4o-mini',
    provider: 'openai',
    requestKey,
    agent: template.agents[0],
    text: stagePrompt(activeRun),
    revision: activeRun.revision,
    disclosure: { includeHistory: false, includeInstructions: true },
  };
  const reviewRes = await admin.post(`/api/v1/ai-workspace/agent-runs/${runId}/review`).set(headers).send(reviewBody).expect(200);
  const confirmation = reviewRes.body.data.confirmation as string;
  expect(confirmation).toMatch(/^[a-f0-9]{64}$/);

  const stageText = 'نتيجة البحث المعتمدة حول مؤتمر المناخ بدون أي اختلاق.';
  const sseBody = [
    `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: stageText })}\n\n`,
    `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 12, total_tokens: 22 } } })}\n\n`,
  ].join('');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(sseBody, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })));

  const genRes = await admin.post(`/api/v1/ai-workspace/agent-runs/${runId}/generate`).set(headers).send({
    ...reviewBody,
    disclosure: { includeHistory: false, includeInstructions: true, confirmation },
  }).expect(200);
  expect(genRes.text).toContain('"type":"complete"');

  const afterRun = (await admin.get(`/api/v1/ai-workspace/agent-runs/${runId}`).expect(200)).body.data;
  expect(afterRun.phase).toBe('review');
  expect(afterRun.attempts[0]?.text).toBe(stageText);

  const memberShared = await member.get(`/api/v1/ai-workspace/agent-runs/project/${projectId}`).expect(200);
  expect(memberShared.body.data).toHaveLength(1);
  expect(memberShared.body.data[0].id).toBe(runId);
  expect(memberShared.body.data[0].draftScope).toBe('');
  const projectRuns = '/api/v1/ai-workspace/agent-runs/project/' + projectId;
  const feedback = { id: runId, revision: afterRun.revision, response: 'ready' };
  await admin.post(projectRuns + '/review').set(headers).send(feedback).expect(403);
  await member.post(projectRuns + '/review').set(headers).send({ ...feedback, revision: 1 }).expect(409);
  const claim = { ...feedback, response: 'claim' };
  await admin.post(projectRuns + '/review').set(headers).send(claim).expect(403);
  const competing = await Promise.all([member, deputy].map(person => person.post(projectRuns + '/review').set(headers).send(claim)));
  expect(competing.map(x => x.status).sort()).toEqual([200, 409]);
  const denied = competing[0].status === 200 ? deputy : member;
  await denied.post(projectRuns + '/review').set(headers).send(feedback).expect(409);
  await admin.post(projectRuns + '/review').set(headers).send({ ...feedback, response: 'release' }).expect(200);
  await member.post(projectRuns + '/review').set(headers).send(claim).expect(200);
  expect((await member.get(projectRuns)).body.data[0].peerReview.held).toBe('mine');
  expect((await admin.get(projectRuns)).body.data[0].peerReview.held).toBe('other');
  await admin.post(projectRuns + '/review').set(headers).send({ ...feedback, response: 'release' }).expect(200);
  expect((await member.get(projectRuns)).body.data[0].peerReview.held).toBeUndefined();
  await member.post(projectRuns + '/review').set(headers).send(feedback).expect(200);
  await member.post(projectRuns + '/review').set(headers).send(feedback).expect(200);
  expect((await admin.get(projectRuns)).body.data[0]).toMatchObject({
    phase: 'review', revision: afterRun.revision, peerReview: { ready: 1, revise: 0 },
  });
  const otherRun = randomUUID();
  const base = '/api/v1/ai-workspace/agent-runs';
  await member.post(base).set(headers).send({
    id: otherRun, projectId, agents: ['researcher'], task: 'تغطية ميدانية', suggestions: false, attemptLimit: 1,
  }).expect(201);
  const target = base + '/' + otherRun;
  const active = (await member.post(target).set(headers).send({ revision: 1, action: 'confirm' }).expect(200)).body.data;
  await admin.put('/api/v1/ai-workspace/projects/' + projectId + '/members').set(headers)
    .send({ version: 2, members: [] }).expect(200);
  await member.get(projectRuns).expect(404);
  await member.post(projectRuns + '/review').set(headers).send(feedback).expect(404);
  await member.get(target).expect(404);
  await member.post(target).set(headers).send({ revision: 2, action: 'pause' }).expect(404);
  await member.post(target + '/review').set(headers).send({ ...reviewBody, text: stagePrompt(active), revision: 2 }).expect(404);
  expect((await member.get(base)).body.data.map((row: { id: string }) => row.id)).not.toContain(otherRun);
  expect((await admin.get(projectRuns)).body.data.find((row: { id: string }) => row.id === runId).peerReview.ready).toBe(0);

  await outsider.get(`/api/v1/ai-workspace/agent-runs/project/${projectId}`).expect(404);
  expect(JSON.stringify(server.db.listCollection('auditLogs'))).not.toContain(stageText);
});

it('resolves active record context and tools safely while blocking sensitive, embargoed, and cross-station items', () => {
  const editorRow = server.db.listCollection('users').find(row => row.d.email === 'editor@akhbar.tv')!;
  const actor = buildAuthContext(server.db, editorRow.d, 'sess-ctx');

  const safeCtx = resolveActiveRecordContext(server.db, actor, { kind: 'news', id: 'news-safe' });
  expect(safeCtx).not.toBeNull();
  expect(safeCtx?.title).toContain('مؤتمر المناخ');

  expect(resolveActiveRecordContext(server.db, actor, { kind: 'news', id: 'news-sensitive' })).toBeNull();
  expect(resolveActiveRecordContext(server.db, actor, { kind: 'news', id: 'news-embargoed' })).toBeNull();
  expect(resolveActiveRecordContext(server.db, actor, { kind: 'news', id: 'news-other-station' })).toBeNull();

  const tools = hydrateAgentToolContext(server.db, actor, {
    activeRecord: { kind: 'bulletin', id: 'bul-1' },
    agentId: 'reviewer',
    query: 'مؤتمر المناخ',
    useTools: true,
  });
  expect(tools.some(item => item.tool === 'check_bulletin_readiness')).toBe(true);
});
