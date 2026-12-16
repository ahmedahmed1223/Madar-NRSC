import { createHash, randomUUID } from 'node:crypto';
import type request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { BusinessWriteError } from '../../src/server/postgres/businessCommands';
import { agentHandoverDigest, agentRun, stagePrompt, approvedStageText } from '../../src/shared/aiWorkspaceAgentRuns';
import { defaultWorkspaceCapabilities } from '../../src/shared/aiWorkspaceLocalSettings';
import { createTestServer, loginAgent } from '../helpers';

const base = '/api/v1/ai-workspace/agent-runs';
const headers = { 'X-NRCS-Client': 'web' };
const task = 'مراجعة مصادر الملف الاقتصادي';
const output = 'مخرج محلي يحتاج إلى اعتماد';
let server: Awaited<ReturnType<typeof createTestServer>>;
let owner: request.Agent;
let other: request.Agent;

function policy(enabled: boolean, instance = server) {
  instance.db.transaction(() => instance.db.setMeta('integrations.aiWorkspace.localPolicy.v1', JSON.stringify({
    revision: randomUUID(), values: { enabled, allowedModels: ['qwen3:8b'], defaultModel: 'qwen3:8b' },
  })));
}

function enableWorkspace(instance: typeof server) {
  const settings = instance.db.getRow('settings', 'singleton')!;
  instance.db.writeRow('settings', 'singleton', {
    ...settings.d, moduleAccess: { ...settings.d.moduleAccess,
      aiWorkspace: { mode: 'everyone' }, editorialAi: { mode: 'everyone' } },
  }, settings.p, null);
  policy(true, instance);
}

beforeAll(async () => {
  vi.stubEnv('OLLAMA_NO_CLOUD', 'true');
  server = await createTestServer();
  enableWorkspace(server);
  owner = await loginAgent(server.app, 'admin@akhbar.tv');
  other = await loginAgent(server.app, 'editor@akhbar.tv');
});
afterAll(() => { server?.close(); vi.unstubAllEnvs(); });

const plan = () => ({ id: randomUUID(), task, agents: ['researcher', 'editor'], suggestions: true, attemptLimit: 2 });
const create = (input: object) => owner.post(base).set(headers).send(input);
const transition = (id: string, revision: number, action: string, text?: string) =>
  owner.post(base + '/' + id).set(headers).send({ revision, action, ...(text && { text }) });

it('persists a reviewed plan, keeps each attempt and requires independent approval before advancing', async () => {
  const input = plan();
  const created = await create(input).expect(201);
  expect(created.body.data).toMatchObject({ id: input.id, phase: 'plan', revision: 1, index: 0 });
  await create(input).expect(201);
  await create({ ...input, task: 'تغيير' }).expect(409);
  await transition(input.id, 1, 'submit', output).expect(409);
  const started = await transition(input.id, 1, 'confirm').expect(200);
  expect(started.body.data).toMatchObject({ phase: 'active', index: 0, revision: 2 });
  await transition(input.id, 2, 'submit', output).expect(200);
  await transition(input.id, 2, 'submit', output).expect(409);
  await transition(input.id, 3, 'pause').expect(200);
  await transition(input.id, 4, 'approve').expect(409);
  const restored = (await owner.get(base).expect(200)).body.data;
  expect(restored).toMatchObject([{ id: input.id, paused: true, phase: 'review', revision: 4 }]);
  await transition(input.id, 4, 'resume').expect(200);
  await transition(input.id, 5, 'retry').expect(200);
  await transition(input.id, 6, 'submit', 'النص المصحح').expect(200);
  await transition(input.id, 7, 'retry').expect(409);
  const approved = await transition(input.id, 7, 'approve').expect(200);
  expect(approved.body.data.index).toBe(1);
  expect(approved.body.data.attempts).toMatchObject([
    { agent: 'researcher', text: output, status: 'returned' },
    { agent: 'researcher', text: 'النص المصحح', status: 'approved' },
  ]);
  await transition(input.id, 8, 'approve').expect(409);
  await transition(input.id, 8, 'submit', 'مسودة نهائية').expect(200);
  const completed = await transition(input.id, 9, 'approve').expect(200);
  expect(completed.body.data).toMatchObject({ phase: 'done', index: 2, revision: 10, canPreviewCard: true });
  expect(agentHandoverDigest([completed.body.data, completed.body.data])).toEqual([
    { task, text: 'النص المصحح' }, { task, text: 'مسودة نهائية' },
  ]);
  expect(agentHandoverDigest([{ ...completed.body.data, phase: 'cancelled' }])).toEqual([]);
  const settings = server.db.getRow('settings', 'singleton')!;
  try {
    server.db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: {
      ...settings.d.moduleAccess, assignments: { mode: 'finishing' },
    } }, settings.p, null);
    expect((await owner.get(base + '/' + input.id).expect(200)).body.data.canPreviewCard).toBeUndefined();
  } finally {
    server.db.writeRow('settings', settings.id, settings.d, settings.p, null);
  }
  await transition(input.id, 10, 'cancel').expect(409);
  const audit = server.db.listCollection('auditLogs').filter(row => row.d.targetId === input.id);
  expect(audit.length).toBe(10);
  expect(JSON.stringify(audit)).not.toContain(output);
  expect(JSON.stringify(audit)).not.toContain(task);
});

it('rechecks one job before previewing only approved, explicitly selected outputs in stage order', async () => {
  const input = plan();
  const path = base + '/' + input.id;
  await create(input).expect(201);
  await transition(input.id, 1, 'confirm').expect(200);
  await transition(input.id, 2, 'submit', 'اقتراح مردود').expect(200);
  await transition(input.id, 3, 'retry').expect(200);
  await transition(input.id, 4, 'submit', 'ملخص البحث').expect(200);
  const partial = (await transition(input.id, 5, 'approve').expect(200)).body.data;
  expect(approvedStageText(partial, partial, ['researcher'])).toBeNull();
  await transition(input.id, 6, 'submit', 'الصياغة الأخيرة').expect(200);
  const done = (await transition(input.id, 7, 'approve').expect(200)).body.data;
  const snapshot = await owner.get(path).expect(200);
  expect(snapshot.headers['cache-control']).toContain('no-store');
  const fresh = snapshot.body.data;
  expect(fresh).toEqual(done);
  expect(approvedStageText(done, fresh, [])).toBeNull();
  expect(approvedStageText(done, fresh, ['producer'])).toBeNull();
  expect(approvedStageText(done, fresh, ['editor', 'editor'])).toBeNull();
  expect(approvedStageText(done, fresh, ['editor'])).toBe('الصياغة الأخيرة');
  expect(approvedStageText(done, fresh, ['editor', 'researcher'])).toBe('ملخص البحث\n\nالصياغة الأخيرة');
  for (const change of [{ id: randomUUID() }, { revision: 99 }, { draftScope: partial.draftScope },
    { phase: 'cancelled' }, { paused: true }, { attempts: [done.attempts[0]] }]) {
    expect(approvedStageText(done, { ...fresh, ...change }, ['researcher'])).toBeNull();
  }
  await other.get(path).expect(404);
  await owner.get(path + '?scope=other').expect(400);
  policy(false);
  try { await owner.get(path).expect(403); } finally { policy(true); }
  const renewed = (await owner.get(path).expect(200)).body.data;
  expect(approvedStageText(done, renewed, ['researcher'])).toBeNull();
  expect(renewed.revision).toBe(done.revision);
});

it('rejects unknown commands, duplicate roles and attempts to bypass account scope, cancellation or policy', async () => {
  const input = { ...plan(), suggestions: false };
  await create({ ...input, agents: ['editor', 'editor'] }).expect(400);
  await create({ ...input, attemptLimit: 4 }).expect(400);
  await create({ ...input, agents: ['publisher'] }).expect(400);
  await create({ ...input, station: 'other' }).expect(400);
  await create(input).expect(201);
  await transition(input.id, 1, 'publish').expect(400);
  await transition(input.id, 1, 'confirm').expect(200);
  await other.post(base + '/' + input.id).set(headers).send({ revision: 2, action: 'approve' }).expect(404);
  expect((await other.get(base)).text).not.toContain(task);
  server.db.transaction(() => server.db.setMeta('integrations.aiWorkspace.localPolicy.v1', JSON.stringify({
    revision: randomUUID(), values: { enabled: true, allowedModels: ['qwen3:8b'], defaultModel: 'qwen3:8b',
      capabilities: { ...defaultWorkspaceCapabilities, agents: false } },
  })));
  await create(plan()).expect(403);
  await transition(input.id, 2, 'submit', output).expect(403);
  policy(false);
  await owner.get(base).expect(403);
  await transition(input.id, 2, 'submit', output).expect(403);
  policy(true);
  await transition(input.id, 2, 'pause').expect(200);
  await transition(input.id, 3, 'cancel').expect(200);
  await transition(input.id, 4, 'resume').expect(409);
  await transition(input.id, 4, 'submit', output).expect(409);
});

it('rechecks the active station and assigned profile on every read and write', async () => {
  const user = server.db.listCollection('users').find(row => row.d.email === 'editor@akhbar.tv')!;
  const job = { ...plan(), agents: ['editor'] };
  await other.post(base).set(headers).send(job).expect(201);
  const settings = server.db.getRow('settings', 'singleton')!;
  try {
    server.db.writeRow('users', user.id, { ...user.d, stationId: 'alternative' }, user.p, null);
    expect((await other.get(base).expect(200)).body.data).toEqual([]);
    await other.post(base + '/' + job.id).set(headers).send({ revision: 1, action: 'confirm' }).expect(404);
    server.db.writeRow('users', user.id, user.d, user.p, null);
    server.db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: {
      ...settings.d.moduleAccess, editorialAi: { mode: 'disabled' },
    } }, settings.p, null);
    expect((await other.get(base).expect(200)).body.data).toEqual([]);
    await other.post(base + '/' + job.id).set(headers).send({ revision: 1, action: 'confirm' }).expect(404);
    await other.post(base).set(headers).send({ ...job, id: randomUUID() }).expect(403);
  } finally {
    server.db.writeRow('users', user.id, user.d, user.p, null);
    server.db.writeRow('settings', settings.id, settings.d, settings.p, null);
  }
  expect((await other.get(base).expect(200)).body.data[0]).toMatchObject({ id: job.id, revision: 1 });
});

// Pin the strict shape accepted by the 7.10 reader, including its optional fields.
const run710 = agentRun.pick({
  id: true, task: true, agents: true, suggestions: true, attemptLimit: true, revision: true,
  phase: true, paused: true, index: true, updatedAt: true, confirmedAt: true, generations: true, attempts: true,
}).strict();
function keysFor(id: string, email = 'admin@akhbar.tv') {
  const user = server.db.listCollection('users').find(row => row.d.email === email)!;
  const scope = createHash('sha256').update(JSON.stringify([user.id, user.d.stationId ?? null, user.d.departmentId ?? null])).digest('hex');
  return { run: 'aiWorkspace:agentRuns:' + scope + ':' + id, draft: 'aiWorkspace:agentStageDraft:' + scope + ':' + id };
}

it('keeps raw 7.10 records readable and ignores a stale sidecar when an older client advances the stage', async () => {
  const job = plan();
  await create(job).expect(201);
  const active = (await transition(job.id, 1, 'confirm').expect(200)).body.data;
  const text = 'مسودة الباحث الخاصة التي لا يراها المحرر';
  await owner.post(base + '/' + job.id).set(headers).send({
    action: 'draft', text, revision: active.revision, draftScope: active.draftScope,
  }).expect(200);
  const keys = keysFor(job.id);
  const db = server.db;
  const raw = db.getMeta(keys.run)!;
  const run = run710.parse(JSON.parse(raw));
  expect(raw).not.toContain(text);
  expect(run.revision).toBe(3);
  expect(JSON.parse(db.getMeta(keys.draft)!)).toMatchObject({ text, version: 3 });
  // Simulate submit and approve by 7.10. That server is unaware of the private draft.
  const now = Date.now();
  db.transaction(() => db.setMeta(keys.run, JSON.stringify(run710.parse({
    ...run, revision: 5, index: 1, updatedAt: now,
    attempts: [{ agent: 'researcher', text: output, status: 'approved', submittedAt: now, reviewedAt: now }],
  }))));
  const restored = await owner.get(base).expect(200);
  expect(restored.text).not.toContain(text);
  expect(restored.body.data[0]).toMatchObject({ index: 1, revision: 5, phase: 'active' });
  expect(restored.body.data[0].draft).toBeUndefined();
  await transition(job.id, 5, 'cancel').expect(200);
  expect(db.getMeta(keys.draft)).toBeNull();
  expect(run710.parse(JSON.parse(db.getMeta(keys.run)!)).phase).toBe('cancelled');
});

it('saves a private draft without submitting it and fences every stage revision and account', async () => {
  const a = plan();
  const b = plan();
  const text = '  ملاحظات خاصة لم تجهز للتسليم بعد  ';
  const save = (id: string, revision: number, draftScope: string, value = text) =>
    owner.post(base + '/' + id).set(headers).send({ action: 'draft', revision, draftScope, text: value });
  await create(a).expect(201);
  await create(b).expect(201);
  const active = (await transition(a.id, 1, 'confirm').expect(200)).body.data;
  const another = (await transition(b.id, 1, 'confirm').expect(200)).body.data;
  expect(active.draftScope).toMatch(/^[a-f0-9]{64}$/);
  await save(a.id, 2, another.draftScope).expect(409);
  await save(a.id, 2, active.draftScope, 'x'.repeat(2401)).expect(400);
  await transition(a.id, 2, 'draft', text).expect(400);
  const draft = (await save(a.id, 2, active.draftScope).expect(200)).body.data;
  expect(draft).toMatchObject({ phase: 'active', index: 0, attempts: [], revision: 3, draft: { text, version: 3 } });
  expect(draft.generations).toBeUndefined();
  expect(stagePrompt(draft)).not.toContain(text.trim());
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No transport in this fixture'));
  try {
    await owner.post(base + '/' + a.id + '/generate').set(headers).send({
      revision: draft.revision, agent: 'researcher', text: stagePrompt(draft), model: 'qwen3:8b',
      requestKey: Date.now() + '.' + randomUUID(),
    }).expect(409);
    expect(network).not.toHaveBeenCalled();
  } finally { network.mockRestore(); }
  await save(a.id, 2, active.draftScope, 'قديم').expect(409);
  await save(a.id, 3, active.draftScope, 'قديم').expect(409);
  const restored = await owner.get(base).expect(200);
  expect(restored.headers['cache-control']).toContain('no-store');
  expect(restored.body.data.find((item: { id: string }) => item.id === a.id)).toEqual(draft);
  expect(restored.body.data.find((item: { id: string }) => item.id === b.id)).toEqual(another);
  expect((await other.get(base).expect(200)).text).not.toContain(text);
  await other.post(base + '/' + a.id).set(headers).send({ revision: 3, action: 'draft', draftScope: draft.draftScope, text }).expect(404);
  policy(false);
  try {
    await owner.get(base).expect(403);
    await save(a.id, 3, draft.draftScope).expect(403);
  } finally { policy(true); }
  const command = (run: typeof draft, action: string, value?: string) => owner.post(base + '/' + a.id).set(headers)
    .send({ action, revision: run.revision, draftScope: run.draftScope, text: value });
  await transition(a.id, 3, 'submit', 'فوق المسودة').expect(409);
  await command(draft, 'pause').expect(409);
  const rechecked = (await owner.get(base).expect(200)).body.data.find((item: { id: string }) => item.id === a.id);
  const paused = (await command(rechecked, 'pause').expect(200)).body.data;
  expect(paused.draft).toBeUndefined();
  await save(a.id, paused.revision, paused.draftScope).expect(409);
  const resumed = (await command(paused, 'resume').expect(200)).body.data;
  expect(resumed.draft.text).toBe(text);
  const keys = keysFor(a.id);
  const before = [server.db.getMeta(keys.run), server.db.getMeta(keys.draft)];
  const remove = server.db.deleteMeta.bind(server.db);
  const interrupted = vi.spyOn(server.db, 'deleteMeta').mockImplementation(key => {
    remove(key);
    if (key === keys.draft) throw new BusinessWriteError(503, 'synthetic draft removal failure');
  });
  try { await command(resumed, 'submit', output).expect(503); }
  finally { interrupted.mockRestore(); }
  expect([server.db.getMeta(keys.run), server.db.getMeta(keys.draft)]).toEqual(before);
  const submitted = (await command(resumed, 'submit', output).expect(200)).body.data;
  expect(submitted.draft).toBeUndefined();
  expect(server.db.getMeta(keysFor(a.id).draft)).toBeNull();
  expect(submitted.attempts).toMatchObject([{ text: output, status: 'submitted' }]);
  await save(a.id, submitted.revision, submitted.draftScope).expect(409);
  const returned = (await command(submitted, 'retry').expect(200)).body.data;
  expect(returned.draft).toBeUndefined();
  await save(a.id, returned.revision, resumed.draftScope).expect(409);
  const rewritten = (await save(a.id, returned.revision, returned.draftScope).expect(200)).body.data;
  const discarded = (await save(a.id, rewritten.revision, rewritten.draftScope, '').expect(200)).body.data;
  expect(discarded.draft).toBeUndefined();
  expect(server.db.getMeta(keysFor(a.id).draft)).toBeNull();
  const saved = (await save(a.id, discarded.revision, discarded.draftScope).expect(200)).body.data;
  const cancelled = (await command(saved, 'cancel').expect(200)).body.data;
  expect(cancelled.draft).toBeUndefined();
  expect(server.db.getMeta(keysFor(a.id).draft)).toBeNull();
  await save(a.id, cancelled.revision, cancelled.draftScope).expect(409);
  expect((await owner.get(base)).text).not.toContain(text);
  const closed = (await transition(b.id, 2, 'submit', output).expect(200)).body.data;
  const next = (await transition(b.id, closed.revision, 'approve').expect(200)).body.data;
  await save(b.id, next.revision, another.draftScope).expect(409);
  await transition(b.id, next.revision, 'submit', output).expect(200);
  const done = (await transition(b.id, next.revision + 1, 'approve').expect(200)).body.data;
  await save(b.id, done.revision, done.draftScope).expect(409);
  expect(JSON.stringify(server.db.listCollection('auditLogs'))).not.toContain(text.trim());
});

it('restores the same draft in a fresh authorized session only in its original database, department and role', async () => {
  const second = await createTestServer();
  const user = server.db.listCollection('users').find(row => row.d.email === 'editor@akhbar.tv')!;
  const settings = server.db.getRow('settings', 'singleton')!;
  const input = { ...plan(), agents: ['editor'] };
  const path = base + '/' + input.id;
  const text = 'مسودة خاصة بقاعدة واحدة';
  const start = async (agent: request.Agent) => {
    await agent.post(base).set(headers).send(input).expect(201);
    return (await agent.post(path).set(headers).send({ revision: 1, action: 'confirm' }).expect(200)).body.data;
  };
  const save = (agent: request.Agent, { revision, draftScope }: { revision: number; draftScope: string }) =>
    agent.post(path).set(headers).send({ action: 'draft', text, revision, draftScope });
  try {
    enableWorkspace(second);
    expect(second.db.dbId).not.toBe(server.db.dbId);
    const elsewhere = await loginAgent(second.app, 'editor@akhbar.tv');
    const first = await start(other);
    const twin = await start(elsewhere);
    expect(first.revision).toBe(twin.revision);
    await save(elsewhere, first).expect(409);
    const stored = (await save(other, first).expect(200)).body.data;
    expect((await elsewhere.get(base).expect(200)).text).not.toContain(text);
    // Even an exact copy of both records in another database must not hydrate the draft.
    const keys = keysFor(input.id, 'editor@akhbar.tv');
    second.db.transaction(() => {
      second.db.setMeta(keys.run, server.db.getMeta(keys.run)!);
      second.db.setMeta(keys.draft, server.db.getMeta(keys.draft)!);
    });
    const copy = await elsewhere.get(base).expect(200);
    expect(copy.body.data[0].revision).toBe(stored.revision);
    expect(copy.text).not.toContain(text);
    const nextSession = await loginAgent(server.app, 'editor@akhbar.tv');
    const restored = (await nextSession.get(base).expect(200)).body.data[0];
    expect(restored.draft.text).toBe(text);
    expect(restored.draftScope).not.toBe(stored.draftScope);
    await save(nextSession, stored).expect(409);
    server.db.writeRow('users', user.id, { ...user.d, departmentId: 'unrelated' }, user.p, null);
    expect((await other.get(base).expect(200)).text).not.toContain(text);
    await save(other, stored).expect(404);
    server.db.writeRow('users', user.id, user.d, user.p, null);
    server.db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: {
      ...settings.d.moduleAccess, editorialAi: { mode: 'disabled' },
    } }, settings.p, null);
    expect((await other.get(base).expect(200)).text).not.toContain(text);
    await save(other, stored).expect(404);
  } finally {
    server.db.writeRow('settings', settings.id, settings.d, settings.p, null);
    server.db.writeRow('users', user.id, user.d, user.p, null);
    second.close();
  }
}, 30_000);

it('pages older jobs without losing prior jobs after a new insertion', async () => {
  const jobs = Array.from({ length: 12 }, plan);
  for (const job of jobs) await create(job).expect(201);
  const first = (await owner.get(base).expect(200)).body;
  expect(first.data).toHaveLength(10);
  expect(first.next).toBe(jobs[2]!.id);
  await create(plan()).expect(201);
  const older = (await owner.get(base + '?before=' + first.next).expect(200)).body;
  expect(older.data[0].id).toBe(jobs[1]!.id);
  expect(older.data[1].id).toBe(jobs[0]!.id);
  await other.get(base + '?before=' + first.next).expect(409);
});

it('recovers an abandoned stage once without advancing, rerunning or refunding its attempt', async () => {
  const input = plan();
  await create(input).expect(201);
  await transition(input.id, 1, 'confirm').expect(200);
  const key = keysFor(input.id).run;
  const started = JSON.parse(server.db.getMeta(key)!);
  const generation = { id: randomUUID(), agent: 'researcher', state: 'running', model: 'qwen3:8b', startedAt: Date.now() };
  const simulateCrash = () => server.db.transaction(() => server.db.setMeta(key,
    JSON.stringify({ ...started, revision: 3, generations: [generation] })));
  simulateCrash();
  const running = (await owner.get(base).expect(200)).body.data[0];
  await owner.post(base + '/' + input.id).set(headers)
    .send({ revision: 3, action: 'draft', draftScope: running.draftScope, text: output }).expect(409);
  await transition(input.id, 3, 'recover').expect(409);
  generation.startedAt -= 151_000;
  simulateCrash();
  await other.post(base + '/' + input.id).set(headers).send({ action: 'recover', revision: 3 }).expect(404);
  const recovered = await transition(input.id, 3, 'recover').expect(200);
  expect(recovered.body.data).toMatchObject({ revision: 4, index: 0, phase: 'active', attempts: [],
    generations: [{ id: generation.id, state: 'interrupted' }] });
  await transition(input.id, 3, 'recover').expect(409);
  await transition(input.id, 4, 'recover').expect(409);
  await transition(input.id, 4, 'submit', output).expect(200);
});
