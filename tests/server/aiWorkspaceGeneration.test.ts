import express, { type Express } from 'express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, expect, it, vi } from 'vitest';
import { sessionMiddleware } from '../../src/server/auth';
import { BusinessWriteError } from '../../src/server/postgres/businessCommands';
import { workspaceSystemPolicy } from '../../src/server/aiWorkspace/localContext';
import { aiWorkspaceLocalSettingsRouter } from '../../src/server/aiWorkspace/localSettings';
import { defaultWorkspaceCapabilities, type WorkspaceGenerationCapabilities } from '../../src/shared/aiWorkspaceLocalSettings';
import { stagePrompt } from '../../src/shared/aiWorkspaceAgentRuns';
import { aiWorkspaceAgentRunsRouter } from '../../src/server/aiWorkspace/agentRuns';
import { aiWorkspaceGenerationRouter } from '../../src/server/aiWorkspace/generation';
import { aiWorkspaceMemoryRouter } from '../../src/server/aiWorkspace/memory';
import { aiWorkspaceSharedMemoryRouter } from '../../src/server/aiWorkspace/sharedMemory';
import { aiWorkspaceProjectsRouter } from '../../src/server/aiWorkspace/projects';
import { aiWorkspaceProjectMemoryRouter } from '../../src/server/aiWorkspace/projectMemory';
import { aiWorkspaceThreadsRouter } from '../../src/server/aiWorkspace/threads';
import type { LocalChatEvent } from '../../src/server/aiWorkspace/localChat';
import { parseAiTextTariffs } from '../../src/server/aiUsagePricing';
import { createTestServer, DEMO_PASSWORD, loginAgent } from '../helpers';

const base = '/api/v1/ai-workspace';
const headers = { 'X-NRCS-Client': 'web' };
const model = 'qwen3:8b';
const policyKey = 'integrations.aiWorkspace.localPolicy.v1';
type Fixture = Awaited<ReturnType<typeof createTestServer>>;

function setPolicy(db: Fixture['db'], enabled: boolean) {
  db.transaction(() => db.setMeta(policyKey, JSON.stringify({ revision: randomUUID(), values: {
    enabled, allowedModels: [model], defaultModel: model,
  } })));
}

function stationUser(server: Fixture, id: string, stationId: string) {
  const row = server.db.getRow('users', id)!;
  server.db.writeRow('users', id, { ...row.d, stationId, departmentId: 'production',
    customPermissions: ['episodes.view', 'programs.view'] }, row.p, null);
}

function enableWorkspaceModule(server: Fixture) {
  const row = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', 'singleton', { ...row.d, stations: [
    { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
  ], moduleAccess: { ...row.d.moduleAccess, aiWorkspace: { mode: 'everyone' } } }, row.p, null);
  for (const role of server.db.listCollection('roles').filter(item => ['PRODUCER', 'EDITOR', 'PRESENTER'].includes(item.d.roleCode))) {
    server.db.writeRow('roles', role.id, { ...role.d, screens: ['episodes', 'news', 'wires'] }, role.p, null);
  }
}

async function loginCookie(server: Fixture, email: string) {
  const response = await request(server.app).post('/api/v1/auth/login').set(headers).send({ email, password: DEMO_PASSWORD });
  expect(response.status).toBe(200);
  const header = response.headers['set-cookie'];
  const cookie = Array.isArray(header) ? header[0] : header;
  if (!cookie) throw new Error('Session fixture did not return a cookie');
  return cookie.split(';')[0];
}

function actor(app: Express, cookie: string) {
  return {
    get: (path: string) => request(app).get(path).set('Cookie', cookie),
    post: (path: string) => request(app).post(path).set('Cookie', cookie).set(headers),
    put: (path: string) => request(app).put(path).set('Cookie', cookie).set(headers),
    patch: (path: string) => request(app).patch(path).set('Cookie', cookie).set(headers),
  };
}

function requestKey() { return `${Date.now()}.${randomUUID()}`; }

function parseEvents(response: request.Response) {
  return String(response.text ?? '').split(/\r?\n/).flatMap(line => {
    if (!line.startsWith('data: ')) return [];
    try { return [JSON.parse(line.slice(6)) as Record<string, unknown>]; } catch { return []; }
  });
}

it('holds archivist tool output until every citation is valid and the source set is rechecked', async () => {
  const server = await createTestServer();
  const { db, config } = server;
  try {
    enableWorkspaceModule(server);
    stationUser(server, 'usr-1', 'gaza');
    setPolicy(db, true);
    config.aiUsage.dailyRequests = 100;
    config.aiUsage.roleLimits = {};
    const app = express();
    app.use(express.json(), sessionMiddleware(db, config));
    app.use(base, aiWorkspaceThreadsRouter(db));
    let answer = 'رد بلا مراجع';
    let calls = 0;
    let change = false;
    const write = (id: string, summary: string, stationId = 'gaza') => db.writeRow('news', id,
      { id, stationId, title: 'تقرير', summary, status: 'PUBLISHED' }, -10, null);
    app.use(base, aiWorkspaceGenerationRouter(db, config, {
      cloudDisabled: () => true,
      transport: () => ({
        destination: 'http://127.0.0.1:11434/api/chat' as const,
        checkModel: async () => { throw new Error('Unexpected lookup'); },
        async *stream(input): AsyncGenerator<LocalChatEvent> {
          input.beforeChat?.();
          calls++;
          yield { type: 'delta', sequence: 0, text: answer };
          if (change) write('item-a', 'تغيّر مقتطف السدود بعد القراءة.');
          yield { type: 'usage', promptEvalCount: 12, evalCount: 4, elapsedMs: 1 };
          yield { type: 'done', finishReason: 'stop' };
        },
      }),
    }));
    app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (error instanceof BusinessWriteError) { res.status(error.status).json({ code: error.code }); return; }
      next(error);
    });
    const editor = actor(app, await loginCookie(server, 'admin@akhbar.tv'));
    const thread = await editor.post(base + '/threads').send({ requestId: randomUUID(), title: 'الأرشيف' }).expect(201);
    const endpoint = base + '/threads/' + thread.body.data.id + '/generate';
    const send = () => editor.post(endpoint).send({ model, requestKey: requestKey(), text: 'السدود', useTools: true, agent: 'archivist' });
    const local = { model, requestKey: requestKey(), text: 'ما إنجازاتي هذا الأسبوع؟' };
    await editor.post(endpoint).send(local).expect(422, { code: 'AI_LOCAL_REPORT' });
    for (const text of ['كم أنجزت هذا الأسبوع؟', 'كم عدد النشرات هذا الشهر؟', 'عدد طلبات الأقسام اليوم',
      'تقرير نشاط المستخدمين اليوم', 'كم عدد إجازاتي هذا الشهر؟', 'كم عدد إجازاتي في قسم مجهول؟']) {
      await editor.post(endpoint).send({...local,text}).expect(422, {code:'AI_LOCAL_REPORT'});
    }
    await editor.post(endpoint).send({...local, text:'دليل هذه الشاشة'}).expect(422, { code: 'AI_LOCAL_GUIDE' });
    await editor.post(endpoint).send({...local, text:'وين إعدادات المحطات؟'}).expect(422, { code: 'AI_LOCAL_GUIDE' });
    await editor.post(endpoint).send({...local, text:'شو أنجز الفريق هالأسبوع في محطة مجهولة؟'}).expect(422, { code: 'AI_LOCAL_REPORT' });
    await editor.post(base + '/threads/' + thread.body.data.id + '/review').send({ ...local, provider: 'openai',
      disclosure: { includeHistory: false, includeInstructions: false } }).expect(422, { code: 'AI_LOCAL_REPORT' });
    expect(calls).toBe(0);
    expect(JSON.stringify(db.listMetadataWithPrefix('aiWorkspace:turn:'))).not.toContain(local.text);
    write('item-a', 'اكتمال صيانة السدود.');
    write('item-b', 'السدود في محافظة أخرى.', 'beirut');
    await send().expect(422, { code: 'AI_ARCHIVE_INSUFFICIENT' });
    expect(calls).toBe(0);
    write('item-c', 'مشروع السدود الجديد.');
    for (const invalid of ['رد بلا مراجع', '[1] [3]', '[1] [1]', 'ادعاء [1] [2]']) {
      answer = invalid;
      const events = parseEvents(await send().expect(200));
      expect(events.at(-1)).toMatchObject({ type: 'interrupted' });
      expect(events.some(event => event.type === 'delta')).toBe(false);
    }
    expect(JSON.stringify(db.listMetadataWithPrefix('aiWorkspace:turn:'))).not.toMatch(/رد بلا مراجع|ادعاء/);
    answer = '[2] [1]';
    const events = parseEvents(await send().expect(200));
    expect(events.at(-1)).toMatchObject({ type: 'complete' });
    const text = events.find(event => event.type === 'delta')?.text;
    expect(text).toContain('مشروع السدود الجديد.');
    expect(text).toContain('اكتمال صيانة السدود.');
    expect(text).not.toContain('محافظة أخرى');
    change = true;
    const stale = parseEvents(await send().expect(200));
    expect(stale.at(-1)).toMatchObject({ type: 'interrupted' });
    expect(stale.some(event => event.type === 'delta')).toBe(false);
  } finally { server.close(); }
});

it('rechecks the authorized tool results before dispatch and before releasing a streamed answer', async () => {
  const server = await createTestServer();
  const { db, config } = server;
  try {
    enableWorkspaceModule(server);
    stationUser(server, 'usr-1', 'gaza');
    setPolicy(db, true);
    const app = express();
    app.use(express.json(), sessionMiddleware(db, config));
    app.use(base, aiWorkspaceThreadsRouter(db));
    let before = true;
    let dispatches = 0;
    const assign = (assigneeId: string) => db.writeRow('tasks', 'task-qa',
      { id: 'task-qa', stationId: 'gaza', title: 'private-source', assigneeId, status: 'TODO' }, -100, null);
    app.use(base, aiWorkspaceGenerationRouter(db, config, {
      cloudDisabled: () => true, transport: () => ({
        destination: 'http://127.0.0.1:11434/api/chat' as const,
        checkModel: async () => { throw new Error('Unexpected lookup'); },
        async *stream(input): AsyncGenerator<LocalChatEvent> {
          expect(JSON.stringify(input.messages)).toContain('private-source');
          if (before) assign('usr-4');
          input.beforeChat?.();
          dispatches++;
          yield { type: 'delta', sequence: 0, text: 'private-reply' };
          assign('usr-4');
          yield { type: 'delta', sequence: 1, text: 'private-late' };
          yield { type: 'done', finishReason: 'stop' };
        },
      }),
    }));
    const editor = actor(app, await loginCookie(server, 'admin@akhbar.tv'));
    const thread = await editor.post(base + '/threads').send({ requestId: randomUUID(), title: 'أدوات' }).expect(201);
    for (before of [true, false]) {
      assign('usr-1');
      const response = await editor.post(base + '/threads/' + thread.body.data.id + '/generate')
        .send({ model, requestKey: requestKey(), text: 'مهامي اليوم', useTools: true }).expect(200);
      expect(parseEvents(response).at(-1)).toMatchObject({ type: 'interrupted' });
      expect(response.text).not.toContain('private-late');
      expect(dispatches).toBe(before ? 0 : 1);
    }
    expect(JSON.stringify(db.listMetadataWithPrefix('aiWorkspace:turn:'))).not.toContain('private-late');
  } finally { await server.close(); }
});

async function runScenario(server: Fixture) {
  enableWorkspaceModule(server);
  stationUser(server, 'usr-4', 'gaza');
  stationUser(server, 'usr-2', 'gaza');
  stationUser(server, 'usr-5', 'gaza');
  server.config.aiUsage.dailyRequests = 100;
  server.config.aiUsage.roleLimits = {};
  setPolicy(server.db, false);

  const ownerCookie = await loginCookie(server, 'producer@akhbar.tv');
  const editorCookie = await loginCookie(server, 'editor@akhbar.tv');
  const viewerCookie = await loginCookie(server, 'presenter@akhbar.tv');
  const outsiderCookie = await loginCookie(server, 'media@akhbar.tv');
  const adminCookie = await loginCookie(server, 'admin@akhbar.tv');

  let app: Express;
  const captured: Array<{ model: string; messages: Array<{ role: string; content: string }> }> = [];
  let adapterCreations = 0;
  let chatStarts = 0;
  let beforeChatAction: (() => Promise<void>) | undefined;
  let fakeReply = 0;
  let adapterDestination = 'http://127.0.0.1:11434/api/chat';
  const fakeTransport = vi.fn((_config: { enabled: boolean; cloudDisabled: boolean; models: readonly string[] }) => {
    adapterCreations++;
    return {
      destination: adapterDestination,
      stream: (input: { model: string; messages: readonly { role: string; content: string }[]; beforeChat?: () => void }) => (async function* (): AsyncGenerator<LocalChatEvent> {
        if (beforeChatAction) { const action = beforeChatAction; beforeChatAction = undefined; await action(); }
        input.beforeChat?.();
        chatStarts++;
        captured.push({ model: input.model, messages: input.messages.map(message => ({ ...message })) });
        const sequence = ++fakeReply;
        yield { type: 'delta', sequence: 0, text: `رد مصطنع ${sequence}` };
        yield { type: 'usage', promptEvalCount: 12, evalCount: 4, elapsedMs: 2 };
        yield { type: 'done', finishReason: 'stop' };
      })(),
    };
  });

  // Mount the exact production router against a synthetic test database and a transport with no network implementation.
  app = express();
  app.use(express.json());
  app.use(sessionMiddleware(server.db, server.config));
  app.use(base, aiWorkspaceProjectsRouter(server.db));
  app.use(base, aiWorkspaceProjectMemoryRouter(server.db));
  app.use(base, aiWorkspaceThreadsRouter(server.db));
  app.use(base, aiWorkspaceMemoryRouter(server.db));
  app.use(base, aiWorkspaceAgentRunsRouter(server.db, server.config));
  app.use(base, aiWorkspaceSharedMemoryRouter(server.db));
  const remoteCalls: Array<{ provider: string; model: string; content: string[] }> = [];
  let reportSearch = true;
  const requiredSearches: string[] = [];
  app.use(base, aiWorkspaceGenerationRouter(server.db, server.config, {
    transport: fakeTransport as never, cloudDisabled: () => true,
    remoteTransport: async input => {
      remoteCalls.push({ provider: input.provider, model: input.model, content: input.messages.map(m => m.content) });
      if (input.requireWebSearch) requiredSearches.push(input.messages.at(-1)!.content);
      input.onText('رد ');
      input.onText('تجريبي');
      if (input.webSearch) input.onWebResult?.(!reportSearch ? { searched: false, citations: [] } : { searched: true,
        citations: [{ url: 'https://example.org/source', title: 'مصدر اختباري', start: 0, end: 2 }] });
      input.observe({ usage: { input: 10, output: 3, total: 13 }, cost: { kind: 'unknown' }, latencyMs: 1,
        ...(input.webSearch && { webSearchCalls: 1 }) });
    },
  }));
  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (error instanceof BusinessWriteError) { res.status(error.status).json({ success: false, error: error.message, code: error.code }); return; }
    next(error);
  });

  const owner = actor(app, ownerCookie);
  const editor = actor(app, editorCookie);
  const viewer = actor(app, viewerCookie);
  const outsider = actor(app, outsiderCookie);
  const admin = actor(app, adminCookie);
  const availability = await owner.get(base + '/generation');
  expect(availability.status).toBe(200);
  expect(availability.body.data).toMatchObject({ enabled: false, allowedModels: [], defaultModel: null });
  const disabled = await owner.post(base + '/temporary/generate').send({ requestKey: requestKey(), model, text: 'لن يُرسل هذا النص' });
  expect(disabled.status).toBe(503);
  expect(adapterCreations).toBe(0);
  expect(fakeTransport).not.toHaveBeenCalled();

  setPolicy(server.db, true);
  const enabled = await owner.get(base + '/generation');
  expect(enabled.body.data).toMatchObject({ enabled: true, allowedModels: [model], defaultModel: model });
  expect(enabled.headers['cache-control']).toContain('private');
  const editorAvailability = await editor.get(base + '/generation');
  expect(editorAvailability.body.data.allowedAgentIds).toContain('editor');

  const projectResponse = await owner.post(base + '/projects').send({
    requestId: randomUUID(), title: 'مشروع حلقة', scope: 'SHARED',
  });
  expect(projectResponse.status).toBe(201);
  const projectId = projectResponse.body.data.id as string;
  const projectPath = `${base}/projects/${projectId}`;
  const members = await owner.put(projectPath + '/members').send({ version: 1, members: [
    { userId: 'usr-2', role: 'EDITOR' }, { userId: 'usr-5', role: 'VIEWER' },
  ] });
  expect(members.status).toBe(200);
  const instruction = await owner.put(projectPath + '/instructions').send({ version: 0,
    text: 'استخدم أسلوبًا إذاعيًا واضحًا.' + ' كلمة'.repeat(400) + ' قاعدة بعد الألفين لا تدخل السياق' });
  expect(instruction.status).toBe(200);

  const projectMemoryText = 'البند الاصطناعي: تُراجع وقائع الحلقة بالمحطة قبل التسجيل.';
  const projectMemory = await owner.post(projectPath + '/memory').send({ version: 0, key: 'وقائع الحلقة', text: projectMemoryText });
  expect(projectMemory.status).toBe(201);
  const projectMemoryId = projectMemory.body.data.items[0].id as string;

  const memory = await editor.post(base + '/memory').send({ version: 0, requestId: randomUUID(),
    title: 'تفضيل خاص', text: 'يفضّل المستخدم إجابات موجزة.' });
  expect(memory.status).toBe(201);
  const privateTemplate = 'صيغة مرجعية لا تُرسل ضمن الذاكرة';
  const templateRequest = { version: 1, requestId: randomUUID(), title: 'صياغة', text: privateTemplate, template: true };
  expect((await editor.post(base + '/memory').send(templateRequest)).status).toBe(201);
  expect((await editor.post(base + '/memory').send({ ...templateRequest, template: undefined })).status).toBe(409);
  expect((await owner.get(base + '/memory')).text).not.toContain(privateTemplate);
  const sharedText = 'تُكتب أسماء المؤسسات كاملة في أول ذكر.';
  const shared = await admin.post(base + '/shared-memory/institution').send({ version: 0, key: 'تحرير', text: sharedText });
  expect(shared.status).toBe(201);
  const projectQuery = `?project=${encodeURIComponent(projectId)}`;
  const threadResponse = await editor.post(base + '/threads' + projectQuery).send({ requestId: randomUUID(), title: 'خطة الحلقة' });
  expect(threadResponse.status).toBe(201);
  const threadId = threadResponse.body.data.id as string;
  const generatePath = `${base}/threads/${threadId}/generate${projectQuery}`;

  const item = 'aw78-published-fixture';
  server.db.writeRow('news', item, { id: item, title: 'مرجع معلن',
    summary: 'مقتطف منشور من النشرة التجريبية.', content: 'مقتطف منشور من النشرة التجريبية.',
    status: 'PUBLISHED', stationId: 'gaza', authorId: 'usr-2' }, 0, null);
  const version = server.db.getRow('news', item)!.v;
  const evidence = [{ kind: 'news', id: item, version }];
  const stale = await editor.post(generatePath).send({ requestKey: requestKey(), model, text: 'مرجع قديم',
    evidence: [{ kind: 'news', id: item, version: version + 1 }] });
  expect(stale.status).toBe(409);
  expect(chatStarts).toBe(0);
  const firstKey = requestKey();
  const firstText = 'اقترح افتتاحية للحلقة.';
  const first = await editor.post(generatePath).send({ requestKey: firstKey, model, text: firstText, useMemory: true, evidence,
    agent: 'editor', editorialDomain: 'news' });
  expect(first.status).toBe(200);
  expect(parseEvents(first).map(event => event.type)).toEqual(['accepted', 'delta', 'complete']);
  const firstMessages = captured.at(-1)!.messages;
  expect(firstMessages[0]?.content).toContain('استخدم أسلوبًا إذاعيًا واضحًا.');
  expect(firstMessages[0]?.content).not.toContain('قاعدة بعد الألفين');
  expect(parseEvents(first)[0]?.instructions).toContainEqual(expect.stringContaining('أول 1850'));
  expect(firstMessages[0]?.content).toContain('يفضّل المستخدم إجابات موجزة.');
  expect(firstMessages[0]?.content).toContain('مقتطف منشور من النشرة التجريبية.');
  expect(firstMessages[0]?.content).toContain('اختصاص المساعد لهذا الطلب');
  expect(firstMessages[0]?.content).not.toContain(sharedText);
  expect(firstMessages[0]?.content).not.toContain(projectMemoryText);
  expect(firstMessages.at(-1)).toEqual({ role: 'user', content: firstText });

  expect(JSON.stringify(firstMessages)).not.toContain(privateTemplate);
  const secondKey = requestKey();
  const second = await editor.post(generatePath).send({ requestKey: secondKey, model, text: 'تابع من الافتتاحية.', useMemory: true, useSharedMemory: true, useProjectMemory: true });
  expect(second.status).toBe(200);
  const secondMessages = captured.at(-1)!.messages;
  expect(secondMessages.some(message => message.role === 'user' && message.content === firstText)).toBe(true);
  expect(secondMessages.some(message => message.role === 'assistant' && message.content === 'رد مصطنع 1')).toBe(true);
  expect(secondMessages[0]?.content).toContain('يفضّل المستخدم إجابات موجزة.');
  expect(secondMessages[0]?.content).toContain(sharedText);
  expect(secondMessages[0]?.content).toContain(projectMemoryText);
  expect(parseEvents(second)[0]?.instructions).toContain('ذاكرة المشروع');

  const priorStarts = chatStarts;
  const replay = await editor.post(generatePath).send({ requestKey: firstKey, model, text: firstText, useMemory: true, useProjectMemory: false, evidence,
    agent: 'editor', editorialDomain: 'news' });
  expect(replay.status).toBe(200);
  expect(parseEvents(replay).map(event => event.type)).toEqual(['accepted', 'delta', 'complete']);
  expect(parseEvents(replay).some(event => event.type === 'delta' && event.text === 'رد مصطنع 1')).toBe(true);
  expect(chatStarts).toBe(priorStarts);
  const turns = await editor.get(`${base}/threads/${threadId}/turns${projectQuery}`);
  expect(turns.body.data).toHaveLength(2);
  expect(turns.text).not.toContain('تفضيل خاص');
  expect(turns.text).not.toContain(projectMemoryText);

  const forkEndpoint = `${base}/threads/${threadId}/fork${projectQuery}`;
  const targetTurn = turns.body.data[1];
  const forkRequest = { requestId: randomUUID(), turnId: targetTurn.id };
  const fork = await editor.post(forkEndpoint).send(forkRequest);
  expect(fork.status).toBe(201);
  expect(fork.body.data.forkedFrom).toEqual({ threadId, turnId: targetTurn.id });
  const forkId = fork.body.data.id;
  expect((await editor.post(forkEndpoint).send(forkRequest)).body.data.id).toBe(forkId);
  expect((await editor.get(`${base}/threads/${forkId}/draft${projectQuery}`)).body.data.text).toBe(targetTurn.input);
  expect((await editor.get(`${base}/threads/${forkId}/turns${projectQuery}`)).body.data.map((turn: { id: string }) => turn.id))
    .toEqual([turns.body.data[0].id]);
  expect((await viewer.post(forkEndpoint).send({ requestId: randomUUID(), turnId: targetTurn.id })).status).toBe(403);

  const temporaryText = 'سؤال مؤقت بلا سجل.';
  const journalCountBeforeTemporary = server.db.listMetadataWithPrefix('aiWorkspace:turnIndex:').length;
  const temporary = await owner.post(base + '/temporary/generate').send({ requestKey: requestKey(), model, text: temporaryText, useMemory: false });
  expect(temporary.status).toBe(200);
  expect(captured.at(-1)?.messages.at(-1)).toEqual({ role: 'user', content: temporaryText });
  expect(captured.at(-1)?.messages[0]?.content).not.toContain('يفضّل المستخدم إجابات موجزة.');
  expect(captured.at(-1)?.messages[0]?.content).not.toContain(sharedText);
  expect((await owner.post(base + '/temporary/generate').send({ requestKey: requestKey(), model, text: 'ممنوع', useSharedMemory: true })).status).toBe(400);
  expect(server.db.listMetadataWithPrefix('aiWorkspace:turnIndex:')).toHaveLength(journalCountBeforeTemporary);
  const temporaryAgain = await owner.post(base + '/temporary/generate').send({ requestKey: requestKey(), model,
    text: 'تابع من السؤال السابق.', temporaryHistory: [{ role: 'user', text: temporaryText }, { role: 'assistant', text: 'إجابة مؤقتة سابقة' }] });
  expect(temporaryAgain.status).toBe(200);
  expect(captured.at(-1)?.messages).toContainEqual({ role: 'assistant', content: 'إجابة مؤقتة سابقة' });
  expect(server.db.listMetadataWithPrefix('aiWorkspace:turnIndex:')).toHaveLength(journalCountBeforeTemporary);
  expect((await editor.get(base + '/threads' + projectQuery)).body.data).toHaveLength(2);
  expect((await owner.post(base + '/temporary/generate').send({ requestKey: requestKey(), model, text: 'ممنوع', useMemory: true })).status).toBe(400);
  expect((await owner.post(base + '/temporary/generate?project=' + projectId).send({ requestKey: requestKey(), model, text: 'ممنوع', useMemory: false })).status).toBe(400);

  const beforeProjectGuards = chatStarts;
  expect((await owner.post(base + '/temporary/generate').send({ requestKey: requestKey(), model, text: 'ممنوع', useProjectMemory: true })).status).toBe(400);
  const unscoped = await owner.post(base + '/threads').send({ requestId: randomUUID(), title: 'محادثة عامة' });
  expect(unscoped.status).toBe(201);
  expect((await owner.post(base + '/threads/' + unscoped.body.data.id + '/generate').send({
    requestKey: requestKey(), model, text: 'ممنوع', useProjectMemory: true,
  })).status).toBe(400);

  // The synthetic transport can advertise an invalid destination but implements no network calls.
  adapterDestination = 'https://external.invalid/api/chat';
  const wrongTransport = await editor.post(generatePath).send({ requestKey: requestKey(), model, text: 'محاولة بديل غير محلي', useProjectMemory: true });
  expect(parseEvents(wrongTransport).at(-1)?.type).toBe('interrupted');
  expect(chatStarts).toBe(beforeProjectGuards);
  adapterDestination = 'http://127.0.0.1:11434/api/chat';

  beforeChatAction = async () => {
    const disabledMemory = await owner.patch(projectPath + '/memory/' + projectMemoryId).send({ version: 1, enabled: false });
    expect(disabledMemory.status).toBe(200);
  };
  const changedMemory = await editor.post(generatePath).send({ requestKey: requestKey(), model, text: 'ذاكرة تغيّرت أثناء التحضير', useProjectMemory: true });
  expect(parseEvents(changedMemory).at(-1)?.type).toBe('interrupted');
  expect(chatStarts).toBe(beforeProjectGuards);

  const noActiveMemory = await editor.post(generatePath).send({ requestKey: requestKey(), model, text: 'سؤال بعد إيقاف البند', useProjectMemory: true });
  expect(parseEvents(noActiveMemory).at(-1)?.type).toBe('complete');
  expect(parseEvents(noActiveMemory)[0]?.instructions).not.toContain('ذاكرة المشروع');
  expect(captured.at(-1)?.messages[0]?.content).not.toContain(projectMemoryText);

  vi.stubEnv('OLLAMA_NO_CLOUD', 'true');
  try {
    const path = base + '/agent-runs';
    const id = randomUUID();
    const stage = path + '/' + id;
    const call = stage + '/generate';
    const plan = await editor.post(path).send({ id, task: 'مراجعة العنوان', agents: ['researcher', 'editor'], suggestions: true, attemptLimit: 2 });
    expect(plan.status).toBe(201);
    const activated = await editor.post(stage).send({ revision: 1, action: 'confirm' });
    const args = { revision: 2, agent: 'researcher', text: stagePrompt(activated.body.data), model, requestKey: requestKey() };
    const beforeStage = chatStarts;
    expect((await owner.post(call).send(args)).status).toBe(409);
    expect((await editor.post(call).send({ ...args, provider: 'openai' })).status).toBe(400);
    expect((await editor.post(call).send({ ...args, text: 'نص مختلف' })).status).toBe(409);
    expect(parseEvents(await editor.post(call).send(args)).at(-1)?.type).toBe('complete');
    expect((await editor.post(call).send(args)).status).toBe(409);
    const review = (await editor.get(path)).body.data[0];
    expect(review).toMatchObject({ phase: 'review', index: 0, revision: 4, generations: [{ state: 'complete', tokens: 16, model }] });
    expect(review.attempts[0].generationId).toBe(review.generations[0].id);
    const second = (await editor.post(stage).send({ action: 'approve', revision: 4 })).body.data;
    expect(stagePrompt(second)).toContain(review.attempts[0].text);
    beforeChatAction = async () => {
      expect((await editor.post(stage).send({ revision: 6, action: 'pause' })).status).toBe(200);
    };
    const blocked = await editor.post(call).send({ revision: 5, agent: 'editor', text: stagePrompt(second), model, requestKey: requestKey() });
    expect(parseEvents(blocked).at(-1)?.type).toBe('interrupted');
    expect((await editor.get(path)).body.data[0]).toMatchObject({ paused: true, index: 1, generations: [{ state: 'complete' }, { state: 'interrupted' }] });
    expect(chatStarts).toBe(beforeStage + 1);
  } finally { vi.unstubAllEnvs(); }

  const beforeRevocationStarts = chatStarts;
  expect((await viewer.post(`${base}/temporary/generate`).send({ requestKey: requestKey(), model, text: 'محاولة غير مصرّح بها' })).status).toBe(200);
  // Temporary work remains account scoped. A named project is available only to its current members.
  const viewerProjectThread = await viewer.post(base + '/threads' + projectQuery).send({ requestId: randomUUID(), title: 'ممنوع' });
  expect([403, 404]).toContain(viewerProjectThread.status);
  expect(chatStarts).toBe(beforeRevocationStarts + 1);
  expect((await outsider.post(base + '/threads' + projectQuery).send({ requestId: randomUUID() })).status).toBe(404);

  // Revoke the editor after request setup but before the simulated transport's final dispatch gate.
  beforeChatAction = async () => {
    const revoked = await owner.put(projectPath + '/members').send({ version: 2, members: [{ userId: 'usr-5', role: 'VIEWER' }] });
    expect(revoked.status).toBe(200);
  };
  const startsBeforeRevokedDispatch = chatStarts;
  const revokedRequest = await editor.post(generatePath).send({ requestKey: requestKey(), model, text: 'يجب ألا يصل بعد سحب عضويتي.', useMemory: true, useProjectMemory: true });
  expect(revokedRequest.status).toBe(200);
  expect(parseEvents(revokedRequest).at(-1)?.type).toBe('interrupted');
  expect(chatStarts).toBe(startsBeforeRevokedDispatch);

  const route = { provider: 'openai', model: 'test-alpha' };
  const configureRemote = (allowContext = false, webSearchModels?: string[], allowHistoryOnly = false, webBlockedStations?: string[]) => {
    server.db.transaction(() => server.db.setMeta(policyKey, JSON.stringify({ revision: randomUUID(), values: {
      enabled: false, allowedModels: [], defaultModel: null, remote: { routes: [route], allowContext, webSearchModels, allowHistoryOnly, webBlockedStations },
    } })));
  };
  server.config.openai.apiKey = 'synthetic-fixture';
  expect((await owner.get(base + '/generation')).body.data.remoteRoutes).toBeUndefined();
  configureRemote();
  expect((await owner.get(base + '/generation')).body.data.remoteRoutes).toEqual([route]);
  const remoteThread = await owner.post(base + '/threads' + projectQuery).send({ requestId: randomUUID(), title: 'تجربة خارجية' });
  const remotePath = base + '/threads/' + remoteThread.body.data.id;
  const review = remotePath + '/review' + projectQuery;
  const send = remotePath + '/generate' + projectQuery;
  const disclosure = { includeHistory: false, includeInstructions: false };
  const remoteFirst = { ...route, text: 'تحية', requestKey: requestKey(), disclosure };
  expect((await owner.post(send).send(remoteFirst)).status).toBe(409);
  expect((await owner.post(review).send({ ...remoteFirst, model: 'another' })).status).toBe(403);
  expect((await owner.post(review).send({ ...remoteFirst, useSharedMemory: true })).status).toBe(403);
  expect((await viewer.post(review).send(remoteFirst)).status).toBeGreaterThanOrEqual(400);
  const remotePreview = await owner.post(review).send(remoteFirst);
  expect(remotePreview.status).toBe(200);
  expect(remotePreview.body.data.messages).toHaveLength(2);
  expect(JSON.stringify(remotePreview.body)).not.toContain(sharedText);
  const remoteConfirmed = { ...remoteFirst, disclosure: { ...disclosure, confirmation: remotePreview.body.data.confirmation } };
  expect((await owner.post(send).send({ ...remoteConfirmed, text: 'تغيّر' })).status).toBe(409);
  expect(remoteCalls).toHaveLength(0);
  const remoteSent = await owner.post(send).send(remoteConfirmed);
  expect(parseEvents(remoteSent).map(e => e.type)).toEqual(['accepted', 'delta', 'delta', 'complete']);
  expect(parseEvents(await owner.post(send).send(remoteConfirmed)).at(-1)?.type).toBe('complete');
  expect(remoteCalls).toHaveLength(1);
  const history = await owner.get(remotePath + '/turns' + projectQuery);
  expect(history.body.data[0]).toMatchObject({ ...route, instructions: ['سياسة مؤسسة مدار'] });
  const follow = { ...route, requestKey: requestKey(), text: 'اختصر ردك', disclosure: { ...disclosure, includeHistory: true } };
  expect((await owner.post(review).send(follow)).status).toBe(403);
  configureRemote(false, undefined, true);
  expect((await owner.get(base + '/generation')).body.data).toMatchObject({ remoteHistory: true, remoteContext: false });
  const followPreview = await owner.post(review).send(follow);
  expect(followPreview.body.data.messages.slice(1).map((m: {content: string}) => m.content))
    .toEqual([remoteFirst.text, 'رد تجريبي', follow.text]);
  expect(JSON.stringify(followPreview.body)).not.toContain(sharedText);
  expect((await owner.post(review).send({ ...follow, disclosure: { ...follow.disclosure, includeInstructions: true } })).status).toBe(403);
  expect((await owner.post(review).send({ ...follow, useSharedMemory: true })).status).toBe(403);
  configureRemote();
  expect((await owner.post(send).send({ ...follow, disclosure: { ...follow.disclosure, confirmation: followPreview.body.data.confirmation } })).status).toBe(403);
  expect(remoteCalls).toHaveLength(1);
  configureRemote(true);
  const remoteSecond = { ...remoteFirst, requestKey: requestKey(), useSharedMemory: true, disclosure: { includeHistory: true, includeInstructions: true } };
  const contextual = await owner.post(review).send(remoteSecond);
  expect(contextual.body.data.messages[0].content).toContain(sharedText);
  expect(contextual.body.data.messages[2].content).toBe('رد تجريبي');
  const regenerate = { ...remoteSecond, text: remoteFirst.text, regenerateFrom: history.body.data[0].id };
  expect((await owner.post(review).send(regenerate)).body.data.messages).toHaveLength(2);
  expect((await owner.post(review).send({ ...regenerate, text: 'تغيير' })).status).toBe(409);
  const body = { ...remoteSecond, disclosure: { ...remoteSecond.disclosure, confirmation: contextual.body.data.confirmation } };
  configureRemote(true);
  expect((await owner.post(send).send(body)).status).toBe(409);
  expect(remoteCalls).toHaveLength(1);
  body.disclosure.confirmation = (await owner.post(review).send(remoteSecond)).body.data.confirmation;
  expect(parseEvents(await owner.post(send).send(body)).at(-1)?.type).toBe('complete');
  expect(remoteCalls[1].content).toEqual(contextual.body.data.messages.map((m: {content: string}) => m.content));
  const previousBudget = server.config.aiUsage.monetaryBudgets;
  server.config.aiUsage.monetaryBudgets = { USD: { daily: '0.10', monthly: '5' } };
  const overBudget = { ...remoteFirst, requestKey: requestKey() };
  const reviewSpend = await owner.post(review).send(overBudget);
  const approvedSpend = { ...overBudget, disclosure: { ...disclosure, confirmation: reviewSpend.body.data.confirmation } };
  expect((await owner.post(send).send(approvedSpend)).status).toBe(503);
  server.config.aiUsageTextTariffs = parseAiTextTariffs(JSON.stringify([{
    provider: route.provider, modelId: route.model, currency: 'USD', priceRef: 'fixture-v1',
    pricedAt: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z',
    inputPerMillion: '2', outputPerMillion: '8', maxChargePerAttempt: '0.40',
  }]));
  expect((await owner.post(send).send(approvedSpend)).status).toBe(429);
  expect(remoteCalls).toHaveLength(2);
  const chatId = (await owner.post(base + '/threads').send({ requestId: randomUUID(), title: 'بحث عام' })).body.data.id;
  const chat = base + '/threads/' + chatId;
  const web = { ...remoteFirst, requestKey: requestKey(), disclosure: { ...disclosure, webSearch: true } };
  expect((await owner.post(chat + '/review').send(web)).status).toBe(403);
  configureRemote(true, [route.model]);
  expect((await owner.get(base + '/generation')).body.data.remoteRoutes).toEqual([{ ...route, webSearch: true }]);
  expect((await owner.get(base + '/generation' + projectQuery)).body.data.remoteRoutes).toEqual([{ ...route, webSearch: true }]);
  expect((await owner.post(review).send({ ...web, useProjectMemory: true })).status).toBe(403);
  expect((await outsider.post(review).send(web)).status).toBe(404);
  expect((await owner.post(review).send({ ...web, disclosure: { ...web.disclosure, includeHistory: true } })).status).toBe(403);
  expect((await owner.post(review).send({ ...web, disclosure: { ...web.disclosure, includeInstructions: true } })).status).toBe(403);
  for (const key of ['includeInstructions', 'includeHistory']) {
    expect((await owner.post(chat + '/review').send({ ...web, disclosure: { ...web.disclosure, [key]: true } })).status).toBe(403);
  }
  const webReview = (await owner.post(chat + '/review').send(web)).body.data;
  expect(webReview.webSearch).toBe(true);
  expect(webReview.messages).toHaveLength(2);
  const nextSearch = async () => {
    const request = { ...web, requestKey: requestKey() };
    const { confirmation } = (await owner.post(chat + '/review').send(request)).body.data;
    return { ...request, disclosure: { ...request.disclosure, confirmation } };
  };
  let webConfirmed = { ...web, disclosure: { ...web.disclosure, confirmation: webReview.confirmation } };
  expect((await owner.post(chat + '/generate').send({ ...webConfirmed, disclosure: { ...webConfirmed.disclosure, webSearch: false } })).status).toBe(409);
  expect((await owner.post(chat + '/generate').send(webConfirmed)).status).toBe(429);
  server.config.aiUsage.monetaryBudgets = {};
  expect((await owner.get(base + '/generation')).body.data.remoteRoutes).toEqual([{ ...route, webSearchUnavailable: 'budget' }]);
  webConfirmed = await nextSearch();
  expect((await owner.post(chat + '/generate').send(webConfirmed)).status).toBe(503);
  expect(remoteCalls).toHaveLength(2);
  server.config.aiUsage.monetaryBudgets = { USD: { daily: '5', monthly: '20' } };
  webConfirmed = await nextSearch();
  const source = { searched: true, citations: [{ url: 'https://example.org/source', title: 'مصدر اختباري', start: 0, end: 2 }] };
  for (let i = 0; i < 2; i++) {
    const response = await owner.post(chat + '/generate').send(webConfirmed);
    expect(parseEvents(response).at(-1)).toMatchObject({ type: 'complete', webResult: source });
  }
  expect((await owner.get(chat + '/turns')).body.data[0].webResult).toEqual(source);
  expect(remoteCalls).toHaveLength(3);
  expect(remoteCalls[2].content).toEqual(webReview.messages.map((message: { content: string }) => message.content));
  configureRemote(true);
  expect((await owner.post(chat + '/generate').send(webConfirmed)).status).toBe(403);
  server.config.aiUsage.monetaryBudgets = previousBudget;
  server.config.aiUsage.dailyRequests = 0;
  const remoteLast = { ...remoteFirst, requestKey: requestKey() };
  const lastReview = await owner.post(review).send(remoteLast);
  expect((await owner.post(send).send({ ...remoteLast, disclosure: { ...disclosure, confirmation: lastReview.body.data.confirmation } })).status).toBe(429);
  expect(remoteCalls).toHaveLength(3);
  setPolicy(server.db, true);
  const startsBeforeBudget = chatStarts;
  const exhausted = await owner.post(base + '/temporary/generate').send({ requestKey: requestKey(), model, text: 'لا يتجاوز الحصة.' });
  expect(exhausted.status).toBe(429);
  expect(chatStarts).toBe(startsBeforeBudget);
  expect(fakeTransport).toHaveBeenCalledTimes(adapterCreations);
  expect(captured.every(item => item.model === model)).toBe(true);

  // A monthly notification target alone never authorizes a search. Exercise the real
  // admin setting, a stale review, a missing price and an enforced zero-dollar budget.
  server.config.aiUsage.dailyRequests = 100;
  server.config.aiUsageTextTariffs = [];
  configureRemote(false, [route.model]);
  const service = '/api/v1/admin/ai/service-settings';
  const administrator = await loginAgent(server.app, 'admin@akhbar.tv');
  let preferences = (await administrator.get(service).expect(200)).body.data;
  const savePolicy = async (providerManagedWebSearch: boolean, hard = false, requireKnownAttemptCost = false, meteringEnabled = true) => {
    const values = { ...preferences.values, meteringEnabled, reportsEnabled: false, requireKnownAttemptCost,
      monetaryBudgets: hard ? { USD: { monthly: '0' } } : {},
      finOps: { ...preferences.values.finOps, monthlyEstimateUsd: '10', providerManagedWebSearch },
    };
    const result = await administrator.put(service).set(headers).send({ expectedVersion: preferences.version, values });
    expect(result.status).toBe(meteringEnabled ? 200 : 400);
    if (meteringEnabled) preferences = result.body.data;
  };
  const available = async () => (await owner.get(base + '/generation')).body.data.remoteRoutes[0];
  await savePolicy(true, false, false, false);
  await savePolicy(false);
  expect(await available()).toMatchObject({ webSearchUnavailable: 'budget' });
  await savePolicy(true);
  configureRemote(false, [route.model], false, ['gaza']);
  expect(await available()).toEqual(route);
  await owner.post(generatePath).send({ ...web, requestKey: requestKey() }).expect(403);
  configureRemote(false, [route.model], false, ['istanbul']);
  expect(await available()).toEqual({ ...route, webSearch: true, providerBilling: true });
  configureRemote(false, [route.model]);
  const staleReview = await nextSearch();
  await savePolicy(false);
  expect((await owner.post(chat + '/generate').send(staleReview)).status).toBe(409);
  await savePolicy(true, true);
  expect(await available()).toMatchObject({ webSearchUnavailable: 'tariff' });
  expect((await owner.post(chat + '/generate').send(await nextSearch())).status).toBe(503);
  await savePolicy(true, false, true);
  expect((await owner.post(chat + '/generate').send(await nextSearch())).status).toBe(503);
  expect(remoteCalls).toHaveLength(3);
  await savePolicy(true);
  const before = preferences.finOps.monthlyEstimate.unknown;
  const providerRequest = await nextSearch();
  const approved = await owner.post(chat + '/generate').send(providerRequest);
  expect(parseEvents(approved).at(-1)).toMatchObject({ type: 'complete', webResult: source });
  expect(parseEvents(await owner.post(chat + '/generate').send(providerRequest)).at(-1)?.type).toBe('complete');
  expect(remoteCalls).toHaveLength(4);
  expect((await administrator.get(service)).body.data.finOps.monthlyEstimate).toMatchObject({ target: '10', unknown: before + 1 });
  const live = { ...web, text: 'ما آخر أخبار اليوم؟', requestKey: requestKey(), disclosure: { ...web.disclosure, requireWebSearch: true } };
  const projectPreview = (await owner.post(review).send(live).expect(200)).body.data;
  expect(projectPreview.requireWebSearch).toBe(true);
  expect(projectPreview.messages).toEqual([
    { role: 'system', content: expect.stringContaining('ابحث في الويب') }, { role: 'user', content: live.text },
  ]);
  expect(JSON.stringify(projectPreview.messages)).not.toContain(sharedText);
  const projectRequest = { ...live, disclosure: { ...live.disclosure, confirmation: projectPreview.confirmation } };
  expect((await owner.post(send).send({ ...live, disclosure: { ...web.disclosure, confirmation: projectPreview.confirmation } })).status).toBe(409);
  for (let i = 0; i < 2; i++) {
    expect(parseEvents(await owner.post(send).send(projectRequest)).at(-1)).toMatchObject({ type: 'complete', webResult: source });
  }
  expect(requiredSearches).toEqual([live.text]);
  expect(remoteCalls.at(-1)?.content).toEqual(projectPreview.messages.map((m: { content: string }) => m.content));
  reportSearch = false;
  const missing = { ...live, requestKey: requestKey() };
  const { confirmation } = (await owner.post(review).send(missing).expect(200)).body.data;
  const interrupted = await owner.post(send).send({ ...missing, disclosure: { ...live.disclosure, confirmation } });
  expect(parseEvents(interrupted).at(-1)).toMatchObject({ type: 'interrupted', message: expect.stringContaining('لم يؤكد المزوّد') });
  expect(requiredSearches).toHaveLength(2);
}

it('uses only the independently approved instruction at the editorial model boundary after rejection, publication and restore', async () => {
  const server = await createTestServer();
  const { db, config } = server;
  try {
    enableWorkspaceModule(server);
    setPolicy(db, true);
    config.aiUsage.dailyRequests = 100;
    config.aiUsage.roleLimits = {};
    for (const id of ['usr-1', 'usr-2']) stationUser(server, id, 'gaza');
    const editorRow = db.getRow('users', 'usr-2')!;
    db.writeRow('users', editorRow.id, { ...editorRow.d, customPermissions: ['news.review', 'news.edit_own'] }, editorRow.p, null);
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d,
      moduleAccess: { ...settings.d.moduleAccess, editorialAi: { mode: 'everyone' } },
    }, settings.p, null);
    const writerCookie = await loginCookie(server, 'admin@akhbar.tv');
    const reviewerCookie = await loginCookie(server, 'editor@akhbar.tv');
    const writer = actor(server.app, writerCookie);
    const chief = actor(server.app, reviewerCookie);
    const app = express();
    app.use(express.json(), sessionMiddleware(db, config));
    app.use(base, aiWorkspaceThreadsRouter(db));
    const inputs: string[] = [];
    const remote = vi.fn(async () => { throw new Error('Unexpected provider call'); });
    app.use(base, aiWorkspaceGenerationRouter(db, config, {
      cloudDisabled: () => true,
      remoteTransport: remote,
      transport: () => ({
        destination: 'http://127.0.0.1:11434/api/chat' as const,
        checkModel: async () => { throw new Error('Unexpected model lookup'); },
        async *stream(input): AsyncGenerator<LocalChatEvent> {
          input.beforeChat?.();
          expect(input.messages[0].role).toBe('system');
          inputs.push(input.messages[0].content);
          yield { type: 'delta', sequence: 0, text: 'رد محلي معزول' };
          yield { type: 'usage', promptEvalCount: 12, evalCount: 4, elapsedMs: 1 };
          yield { type: 'done', finishReason: 'stop' };
        },
      }),
    }));
    const editor = actor(app, reviewerCookie);
    const thread = await editor.post(base + '/threads').send({ requestId: randomUUID(), title: 'تعليمات التحرير' }).expect(201);
    const endpoint = base + '/threads/' + thread.body.data.id + '/generate';
    const path = '/api/v1/ai-studio/governance';
    const prompt = { key: 'chief-editor-style', domain: 'news', scope: { domain: 'news', stationId: 'gaza', departmentId: 'production' } };
    const original = { title: 'صياغة افتتاحية النشرة', body: 'افتح كل خبر بمكان الحدث وزمنه وفق المصدر.' };
    const rejected = { title: 'عنوان مرفوض خاص', body: 'تعليمة مرفوضة يجب ألا تظهر في مدخلات النموذج.' };
    const updated = { title: 'أولوية المصدر المحدثة', body: 'افتح الخبر بذكر مصدر التصريح قبل تفاصيله.' };
    const propose = (expectedRevision: number, value: typeof original) =>
      writer.post(path).send({ action: 'save-draft', ...prompt, ...value, expectedRevision }).expect(200);
    const decide = (action: string, version: number, expectedRevision: number, principal = chief) =>
      principal.post(path).send({ action, ...prompt, version, expectedRevision });
    const verifyInput = async (expected: typeof original, version: number) => {
      const count = inputs.length;
      const reply = await editor.post(endpoint).send({ requestKey: requestKey(), model, editorialDomain: 'news',
        text: 'صغ الخبر من المواد المتاحة.' }).expect(200);
      expect(parseEvents(reply).at(-1)?.type).toBe('complete');
      expect(inputs).toHaveLength(count + 1);
      const system = inputs.at(-1)!;
      expect(system).toContain(expected.title + ' (الإصدار ' + version + ')\n' + expected.body);
      for (const other of [original, rejected, updated]) {
        if (other === expected) continue;
        expect(system).not.toContain(other.title);
        expect(system).not.toContain(other.body);
      }
    };

    await propose(0, original);
    await decide('publish', 1, 1).expect(200);
    await propose(2, rejected);
    await verifyInput(original, 1);
    await decide('reject', 2, 3, writer).expect(403).expect(({ body }) => {
      expect(body.code).toBe('AI_STUDIO_INDEPENDENT_REVIEW');
    });
    await chief.post(path).send({ ...prompt, action: 'reject', version: 2, expectedRevision: 3,
      scope: { ...prompt.scope, departmentId: 'other' } }).expect(403);
    await decide('reject', 1, 3).expect(404);
    await decide('reject', 2, 2).expect(409);
    const denied = await decide('reject', 2, 3).expect(200);
    expect(denied.body.data.prompts[0]).toMatchObject({ revision: 4, activeVersion: 1, title: original.title,
      versions: [{ status: 'published' }, { number: 2, status: 'rejected', canPublish: false }] });
    for (const operation of ['publish', 'reject', 'revert']) await decide(operation, 2, 4).expect(404);
    await verifyInput(original, 1);

    await propose(4, updated);
    await decide('publish', 3, 5, writer).expect(403);
    await decide('publish', 3, 5).expect(200);
    await verifyInput(updated, 3);
    const restored = await decide('revert', 1, 6, writer).expect(200);
    expect(restored.body.data.prompts[0].versions.at(-1)).toMatchObject({
      number: 4, restoredFrom: 1, status: 'draft', canPublish: false, ...original,
    });
    await decide('publish', 4, 7, writer).expect(403);
    await verifyInput(updated, 3);
    await decide('publish', 4, 7).expect(200);
    await verifyInput(original, 4);
    expect(remote).not.toHaveBeenCalled();
    const audit = db.listCollection('auditLogs').map(row => row.d).filter(row => row.targetId === prompt.key);
    expect(audit.filter(item => item.actionType === 'AI_STUDIO_PROMPT_REJECTED')).toMatchObject([{ userId: 'usr-2' }]);
    expect(JSON.stringify(audit)).not.toContain(rejected.body);
  } finally { server.close(); }
});

it('enforces the same admin capability choices at local dispatch and reviewed external dispatch', async () => {
  const server = await createTestServer();
  const { db, config } = server;
  try {
    enableWorkspaceModule(server);
    stationUser(server, 'usr-2', 'gaza');
    config.aiUsage.dailyRequests = 100;
    config.aiUsage.roleLimits = {};
    config.openai.apiKey = 'synthetic-fixture';
    const app = express();
    app.use(express.json(), sessionMiddleware(db, config));
    app.use(aiWorkspaceLocalSettingsRouter(db, { serviceCloudDisabled: () => true }));
    const local: string[][] = [];
    const remote: string[][] = [];
    app.use(base, aiWorkspaceGenerationRouter(db, config, {
      cloudDisabled: () => true,
      transport: () => ({
        destination: 'http://127.0.0.1:11434/api/chat' as const,
        checkModel: async () => { throw new Error('Unexpected model lookup'); },
        async *stream(input): AsyncGenerator<LocalChatEvent> {
          input.beforeChat?.();
          local.push(input.messages.map(item => item.content));
          yield { type: 'delta', sequence: 0, text: 'رد محلي معزول' };
          yield { type: 'usage', promptEvalCount: 12, evalCount: 4, elapsedMs: 1 };
          yield { type: 'done', finishReason: 'stop' };
        },
      }),
      remoteTransport: async input => {
        remote.push(input.messages.map(item => item.content));
        input.onText('رد خارجي معزول');
        input.observe({ usage: { input: 10, output: 3, total: 13 }, cost: { kind: 'unknown' }, latencyMs: 1 });
      },
    }));
    app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (error instanceof BusinessWriteError) { res.status(error.status).json({ code: error.code }); return; }
      next(error);
    });
    const editorCookie = await loginCookie(server, 'editor@akhbar.tv');
    const adminCookie = await loginCookie(server, 'admin@akhbar.tv');
    const admin = actor(app, adminCookie);
    const chat = actor(app, editorCookie);
    const editor = actor(server.app, editorCookie);
    const settings = '/api/v1/admin/ai/workspace-local-settings';
    const route = { provider: 'openai', model: 'test-alpha' };
    const configure = async (capabilities?: WorkspaceGenerationCapabilities, allowContext = true) => {
      const expectedVersion = (await admin.get(settings).expect(200)).body.data.version;
      const values = { enabled: true, allowedModels: [model], defaultModel: model, capabilities, remote: { routes: [route], allowContext } };
      return (await admin.put(settings).send({ expectedVersion, values }).expect(200)).body.data.policy;
    };
    await configure();
    expect((await chat.get(base + '/generation')).body.data.capabilities).toEqual(defaultWorkspaceCapabilities);
    const project = await editor.post(base + '/projects').send({ requestId: randomUUID(), title: 'مراجعة', scope: 'SHARED' }).expect(201);
    const projectPath = base + '/projects/' + project.body.data.id;
    const directive = 'تعليمة المشروع المحددة للاختبار';
    const memory = 'مرجع الحلقة المحدد للاختبار';
    await editor.put(projectPath + '/instructions').send({ version: 0, text: directive }).expect(200);
    await editor.post(projectPath + '/memory').send({ version: 0, key: 'مرجع', text: memory }).expect(201);
    const query = '?project=' + project.body.data.id;
    const thread = await editor.post(base + '/threads' + query).send({ requestId: randomUUID(), title: 'مراجعة الخيارات' }).expect(201);
    const path = base + '/threads/' + thread.body.data.id;
    const send = path + '/generate' + query;
    const review = path + '/review' + query;
    const disclosure = { includeHistory: false, includeInstructions: true };
    const text = 'رسالة سابقة للاختبار';
    await chat.post(send).send({ requestKey: requestKey(), model, text, useProjectMemory: true }).expect(200);
    expect(local[0][0]).toContain(directive);
    expect(local[0][0]).toContain(memory);
    const draft = { requestKey: requestKey(), ...route, text: 'اقترح عنوانًا', disclosure, useProjectMemory: true };
    const initial = (await chat.post(review).send({ ...draft, disclosure: { ...disclosure, includeHistory: true } }).expect(200)).body.data;
    expect(initial.messages[0].content).toContain(directive);
    expect(initial.messages[1].content).toBe(text);

    const blocked = { history: false, personalMemory: false, sharedMemory: false, projectMemory: false,
      agents: false, evidence: false, editorialInstructions: false };
    await configure(blocked);
    expect((await configure()).capabilities).toEqual(blocked); // Legacy client must not undo the restrictions.
    expect((await chat.get(base + '/generation')).body.data).toMatchObject({ capabilities: blocked, allowedAgentIds: [], remoteContext: true });
    const denial = { code: 'AI_WORKSPACE_CAPABILITY_DISABLED' };
    for (const selection of [{ useMemory: true }, { useSharedMemory: true }, { useProjectMemory: true },
      { agent: 'editor' }, { evidence: [{ kind: 'news', id: 'item-1', version: 1 }] }, { editorialDomain: 'news' }]) {
      const input = { requestKey: requestKey(), text: 'طلب غير مسموح', ...selection };
      await chat.post(send).send({ ...input, model }).expect(403, denial);
      await chat.post(review).send({ ...input, ...route, disclosure }).expect(403, denial);
      await chat.post(send).send({ ...input, ...route, disclosure }).expect(403, denial);
    }
    await chat.post(base + '/temporary/generate').send({ model, text, requestKey: requestKey(),
      temporaryHistory: [{ role: 'user', text }] }).expect(403, denial);
    await chat.post(review).send({ ...draft, useProjectMemory: false, disclosure: { ...disclosure, includeHistory: true } }).expect(403, denial);
    expect(local).toHaveLength(1);
    expect(remote).toHaveLength(0);
    await chat.post(send).send({ requestKey: requestKey(), model, text: draft.text }).expect(200);
    expect(local[1]).toEqual([workspaceSystemPolicy, draft.text]);
    const filtered = (await chat.post(review).send({ ...draft, useProjectMemory: false }).expect(200)).body.data;
    expect(filtered.messages.map((item: { content: string }) => item.content)).toEqual(local[1]);

    await configure({ ...blocked, projectMemory: true });
    const preview = (await chat.post(review).send(draft).expect(200)).body.data;
    expect(preview.messages).toHaveLength(2);
    expect(preview.messages[0].content).toContain(memory);
    expect(preview.messages[0].content).not.toContain(directive);
    const confirm = (confirmation: string) => chat.post(send).send({ ...draft, disclosure: { ...disclosure, confirmation } });
    await configure({ ...blocked, projectMemory: true, agents: true });
    await confirm(preview.confirmation).expect(409);
    expect(remote).toHaveLength(0);
    const fresh = (await chat.post(review).send(draft).expect(200)).body.data;
    expect(parseEvents(await confirm(fresh.confirmation).expect(200)).at(-1)?.type).toBe('complete');
    expect(remote).toEqual([fresh.messages.map((item: { content: string }) => item.content)]);
    await configure(defaultWorkspaceCapabilities, false);
    await chat.post(review).send({ ...draft, requestKey: requestKey() }).expect(403);
    expect(remote).toHaveLength(1);
  } finally { server.close(); }
});

it('gates, streams, scopes, replays, and accounts for synthetic local generation on SQLite', async () => {
  const server = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  try { await runScenario(server); } finally { server.close(); }
});

it.skipIf(!process.env.POSTGRES_TEST_URL)('runs the same generation authorization and journal flow on owned PostgreSQL', async () => {
  const server = await createTestServer({ DATABASE_ENGINE: 'postgresql' });
  try { await runScenario(server); } finally { server.close(); }
});

it('preserves disabled chat operations across legacy saves and rejects stale previews and fork retries', async () => {
  const server = await createTestServer();
  const { db, config } = server;
  try {
    enableWorkspaceModule(server);
    stationUser(server, 'usr-2', 'gaza');
    config.aiUsage.dailyRequests = 100;
    config.aiUsage.roleLimits = {};
    config.openai.apiKey = 'synthetic-fixture';
    const app = express();
    app.use(express.json(), sessionMiddleware(db, config));
    app.use(aiWorkspaceLocalSettingsRouter(db, { serviceCloudDisabled: () => true }));
    app.use(base, aiWorkspaceThreadsRouter(db));
    const remote = vi.fn();
    const local = vi.fn();
    app.use(base, aiWorkspaceGenerationRouter(db, config, {
      cloudDisabled: () => true,
      transport: () => ({
        destination: 'http://127.0.0.1:11434/api/chat' as const,
        checkModel: async () => { throw new Error('Unexpected model lookup'); },
        async *stream(input): AsyncGenerator<LocalChatEvent> {
          input.beforeChat?.();
          local();
          yield { type: 'delta', sequence: 0, text: 'رد اختباري' };
          yield { type: 'done', finishReason: 'stop' };
        },
      }),
      remoteTransport: remote,
    }));
    app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (error instanceof BusinessWriteError) { res.status(error.status).json({ code: error.code }); return; }
      next(error);
    });
    const admin = actor(app, await loginCookie(server, 'admin@akhbar.tv'));
    const editor = actor(app, await loginCookie(server, 'editor@akhbar.tv'));
    const settings = '/api/v1/admin/ai/workspace-local-settings';
    const route = { provider: 'openai', model: 'test-alpha' };
    const configure = async (capabilities?: WorkspaceGenerationCapabilities) => {
      const expectedVersion = (await admin.get(settings).expect(200)).body.data.version;
      const values = { enabled: true, allowedModels: [model], defaultModel: model, capabilities,
        remote: { routes: [route], allowContext: true } };
      return (await admin.put(settings).send({ expectedVersion, values }).expect(200)).body.data.policy.capabilities;
    };
    expect(await configure(defaultWorkspaceCapabilities)).toEqual(defaultWorkspaceCapabilities);
    const thread = await editor.post(base + '/threads').send({ requestId: randomUUID(), title: 'صلاحيات المحادثة' }).expect(201);
    const path = base + '/threads/' + thread.body.data.id;
    const temporary = base + '/temporary';
    const text = 'رسالة اختبار';
    const first = { requestKey: requestKey(), model, text };
    await editor.post(path + '/generate').send(first).expect(200);
    const turnId = (await editor.get(path + '/turns').expect(200)).body.data[0].id;
    const fork = { requestId: randomUUID(), turnId };
    const existing = (await editor.post(path + '/fork').send(fork).expect(201)).body.data;
    const disclosure = { includeHistory: false, includeInstructions: false };
    const input = { ...route, requestKey: requestKey(), text, disclosure };
    const retry = { ...input, requestKey: requestKey(), regenerateFrom: turnId };
    const preview = (await editor.post(temporary + '/review').send(input).expect(200)).body.data;
    const regeneration = (await editor.post(path + '/review').send(retry).expect(200)).body.data;
    const disabled = { ...defaultWorkspaceCapabilities, temporaryChat: false, regeneration: false, branching: false, formattedAnswers: false };
    expect(await configure(disabled)).toEqual(disabled);
    expect(await configure({ ...defaultWorkspaceCapabilities, agents: false })).toEqual({ ...disabled, agents: false });
    expect(await configure()).toEqual({ ...disabled, agents: false });
    expect((await editor.get(base + '/generation')).body.data.capabilities).toEqual({ ...disabled, agents: false });
    const denial = { code: 'AI_WORKSPACE_CAPABILITY_DISABLED' };
    for (const [endpoint, payload, review] of [[temporary, input, preview], [path, retry, regeneration]] as const) {
      await editor.post(endpoint + '/review').send(payload).expect(403, denial);
      await editor.post(endpoint + '/generate').send({ ...payload, disclosure: { ...disclosure, confirmation: review.confirmation } }).expect(403, denial);
    }
    await editor.post(temporary + '/generate').send({ ...first, requestKey: requestKey() }).expect(403, denial);
    await editor.post(path + '/generate').send({ ...first, requestKey: requestKey(), regenerateFrom: turnId }).expect(403, denial);
    await editor.post(path + '/fork').send(fork).expect(403, denial);
    const pendingFork = { ...fork, requestId: randomUUID() };
    await editor.post(path + '/fork').send(pendingFork).expect(403, denial);
    await editor.get(base + '/threads/' + existing.id).expect(200);
    expect((await editor.get(path + '/turns')).body.data).toHaveLength(1);
    expect(local).toHaveBeenCalledTimes(1);
    expect(remote).not.toHaveBeenCalled();
    await editor.post(path + '/generate').send({ ...first, requestKey: requestKey() }).expect(200);
    await configure({ ...disabled, temporaryChat: true, regeneration: true, branching: true });
    await editor.post(temporary + '/generate').send({ ...first, requestKey: requestKey() }).expect(200);
    await editor.post(path + '/generate').send({ ...first, requestKey: requestKey(), regenerateFrom: turnId }).expect(200);
    await editor.post(path + '/fork').send(pendingFork).expect(201);
    expect(local).toHaveBeenCalledTimes(4);
    expect(remote).not.toHaveBeenCalled();
  } finally { server.close(); }
});
