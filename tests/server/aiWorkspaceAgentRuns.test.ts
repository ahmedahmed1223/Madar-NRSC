import { createHash, randomUUID } from 'node:crypto';
import type request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const base = '/api/v1/ai-workspace/agent-runs';
const headers = { 'X-NRCS-Client': 'web' };
const task = 'مراجعة مصادر الملف الاقتصادي';
const output = 'مخرج محلي يحتاج إلى اعتماد';
let server: Awaited<ReturnType<typeof createTestServer>>;
let owner: request.Agent;
let other: request.Agent;

function policy(enabled: boolean) {
  server.db.transaction(() => server.db.setMeta('integrations.aiWorkspace.localPolicy.v1', JSON.stringify({
    revision: randomUUID(), values: { enabled, allowedModels: ['qwen3:8b'], defaultModel: 'qwen3:8b' },
  })));
}

beforeAll(async () => {
  vi.stubEnv('OLLAMA_NO_CLOUD', 'true');
  server = await createTestServer();
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', 'singleton', {
    ...settings.d, moduleAccess: { ...settings.d.moduleAccess,
      aiWorkspace: { mode: 'everyone' }, editorialAi: { mode: 'everyone' } },
  }, settings.p, null);
  owner = await loginAgent(server.app, 'admin@akhbar.tv');
  other = await loginAgent(server.app, 'editor@akhbar.tv');
  policy(true);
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
  expect(completed.body.data).toMatchObject({ phase: 'done', index: 2, revision: 10 });
  await transition(input.id, 10, 'cancel').expect(409);
  const audit = server.db.listCollection('auditLogs').filter(row => row.d.targetId === input.id);
  expect(audit.length).toBe(10);
  expect(JSON.stringify(audit)).not.toContain(output);
  expect(JSON.stringify(audit)).not.toContain(task);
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
  const started = (await transition(input.id, 1, 'confirm').expect(200)).body.data;
  const user = server.db.listCollection('users').find(row => row.d.email === 'admin@akhbar.tv')!;
  const scope = createHash('sha256').update(JSON.stringify([user.id, user.d.stationId ?? null, user.d.departmentId ?? null])).digest('hex');
  const key = 'aiWorkspace:agentRuns:' + scope + ':' + input.id;
  const generation = { id: randomUUID(), agent: 'researcher', state: 'running', model: 'qwen3:8b', startedAt: Date.now() };
  const simulateCrash = () => server.db.transaction(() => server.db.setMeta(key,
    JSON.stringify({ ...started, revision: 3, generations: [generation] })));
  simulateCrash();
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
