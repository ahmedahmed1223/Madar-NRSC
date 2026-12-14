import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { drainFollowRules } from '../../src/server/followRules';
import type { FollowDesk, FollowInput, FollowScope } from '../../src/shared/followRules';
import { createTestServer, loginAgent } from '../helpers';

const api = '/api/v1/follow-rules';
const headers = { 'X-NRCS-Client': 'web' };
const keyword = 'المراصد التجريبية';
const personal: FollowInput = {
  name: 'متابعة الرصد', scope: 'personal', trigger: 'keyword', sourceId: 'wires', condition: keyword,
  action: 'personalTask', recipientId: 'usr-3', stationId: 'gaza',
};
type Agent = Awaited<ReturnType<typeof loginAgent>>;
let server: Awaited<ReturnType<typeof createTestServer>>;

function patchUser(id: string, changes: object) {
  const user = server.db.getRow('users', id)!;
  server.db.writeRow('users', id, { ...user.d, ...changes }, user.p, null);
}

beforeEach(async () => {
  server = await createTestServer();
  vi.useFakeTimers({ toFake: ['Date'] });
  const local = { stationId: 'gaza', departmentId: 'newsroom' };
  patchUser('usr-1', local);
  patchUser('usr-2', { ...local, customPermissions: ['tasks.manage_automation', 'tasks.create_assign'] });
  patchUser('usr-3', { ...local, customPermissions: [] });
  patchUser('usr-4', { ...local, departmentId: 'production' });
  patchUser('usr-6', { ...local, stationId: 'beirut', customPermissions: ['tasks.manage_automation', 'tasks.create_assign'] });
});

afterEach(() => {
  vi.useRealTimers();
  server?.close();
});

const desk = async (agent: Agent, scope: FollowScope): Promise<FollowDesk> =>
  (await agent.get(api).query({ scope }).expect(200)).body.data;
const post = (agent: Agent, body: object, path = '') => agent.post(api + path).set(headers).send(body);
const create = async (agent: Agent, input: FollowInput): Promise<string> =>
  (await post(agent, input).expect(200)).body.data.id;
const change = (agent: Agent, id: string, version: number, action: string) =>
  post(agent, { action, version }, '/' + id);
const advance = () => vi.setSystemTime(Date.now() + 60_000);
function wire(id: string) {
  advance();
  const timestamp = new Date().toISOString();
  const title = keyword + ' ' + id;
  server.db.writeRow('wires', id, { id, title, sourceId: 'agency-test', sourceName: 'وكالة اختبار',
    categories: [], summary: '', publishedAt: timestamp, fetchedAt: timestamp }, server.db.positionBounds('wires').min - 1, null);
  advance();
  return title;
}

it('previews existing matches without side effects and handles duplicate saves and repeated ticks exactly once', async () => {
  const agent = await loginAgent(server.app, 'journalist@akhbar.tv');
  const tasks = () => server.db.listPrivateRecords('personalTasks', personal.recipientId)
    .filter(row => row.d.title.includes(keyword));
  const old = wire('before-rule');
  const initial = await desk(agent, 'personal');
  expect(initial.scopes).toContain('personal');
  expect(initial.sources.keyword.some(source => source.id === 'wires')).toBe(true);
  const preview = (await post(agent, personal, '/preview').expect(200)).body.data;
  expect(preview.matches).toBe(1);
  expect(preview.examples).toEqual([old]);
  expect(tasks()).toHaveLength(0);
  expect((await desk(agent, 'personal')).rules).toHaveLength(0);
  const id = await create(agent, personal);
  expect(id).toBeTruthy();
  expect(await create(agent, personal)).toBe(id);
  expect((await desk(agent, 'personal')).rules.map(rule => rule.id)).toEqual([id]);
  const title = wire('after-rule');
  expect(drainFollowRules(server.db)).toBe(1);
  advance();
  expect(drainFollowRules(server.db)).toBe(0);
  expect(tasks()).toHaveLength(1);
  expect(tasks()[0].d).toMatchObject({ title, ownerId: personal.recipientId, notes: '/wires/after-rule' });
  expect((await desk(agent, 'personal')).rules[0]).toMatchObject({ id, state: 'active', hits: 1 });
  const colleague = await loginAgent(server.app, 'editor@akhbar.tv');
  expect((await desk(colleague, 'personal')).rules.some(rule => rule.id === id)).toBe(false);
});

it('checks personal source rights again at execution and prevents redirecting a personal action to a colleague', async () => {
  const agent = await loginAgent(server.app, 'journalist@akhbar.tv');
  await post(agent, { ...personal, recipientId: 'usr-2' }).expect(403);
  await post(agent, { ...personal, action: 'task' }).expect(403);
  await create(agent, { ...personal, action: 'notify' });
  wire('revoked');
  patchUser('usr-3', { customPermissions: ['!news.view', '!news.create'] });
  expect(drainFollowRules(server.db)).toBe(0);
  expect(server.db.listCollection('notifications').some(row => row.d.linkUrl === '/wires/revoked')).toBe(false);
  expect((await desk(agent, 'personal')).rules[0]).toMatchObject({ state: 'paused', hits: 0 });
  await post(agent, personal, '/preview').expect(403);
});

it('rejects stale pause and resume commands and does not run paused or archived rules', async () => {
  const agent = await loginAgent(server.app, 'journalist@akhbar.tv');
  const id = await create(agent, { ...personal, action: 'notify' });
  const current = async () => (await desk(agent, 'personal')).rules.find(rule => rule.id === id)!;
  const active = await current();
  await change(agent, id, active.version, 'pause').expect(200);
  const paused = await current();
  expect(paused.state).toBe('paused');
  expect(paused.version).toBeGreaterThan(active.version);
  await change(agent, id, active.version, 'resume').expect(409);
  wire('paused');
  expect(drainFollowRules(server.db)).toBe(0);
  await change(agent, id, paused.version, 'resume').expect(200);
  const resumed = await current();
  expect(resumed.state).toBe('active');
  await change(agent, id, active.version, 'pause').expect(409);
  await change(agent, id, resumed.version, 'archive').expect(200);
  wire('archived');
  expect(drainFollowRules(server.db)).toBe(0);
  expect((await desk(agent, 'personal')).rules.some(rule => rule.id === id)).toBe(false);
  expect(server.db.listCollection('notifications').some(row => ['/wires/paused', '/wires/archived'].includes(row.d.linkUrl))).toBe(false);
});

it('limits team recipients by department and station and checks assignment permission on each run', async () => {
  const agent = await loginAgent(server.app, 'editor@akhbar.tv');
  const input: FollowInput = { ...personal, scope: 'team', action: 'task' };
  const team = await desk(agent, 'team');
  const users = team.users.map(user => user.id);
  expect(users).toContain('usr-3');
  for (const recipientId of ['usr-4', 'usr-6']) {
    // Reply responders may be listed without being eligible as team assignees.
    await post(agent, { ...input, recipientId }, '/preview').expect(403);
    await post(agent, { ...input, recipientId }).expect(403);
  }
  await create(agent, input);
  const title = wire('team');
  expect(drainFollowRules(server.db)).toBe(1);
  patchUser('usr-2', { customPermissions: ['!tasks.manage_automation'] });
  wire('revoked-team');
  expect(drainFollowRules(server.db)).toBe(0);
  const tasks = server.db.listCollection('tasks').filter(row => row.d.title.includes(keyword));
  expect(tasks).toHaveLength(1);
  expect(tasks[0].d).toMatchObject({ title, creatorId: 'usr-2', assigneeId: 'usr-3', stationId: 'gaza' });
});

it('requires an independent station approver and executes only the approved system rule', async () => {
  const owner = await loginAgent(server.app, 'admin@akhbar.tv');
  const reviewer = await loginAgent(server.app, 'editor@akhbar.tv');
  const remote = await loginAgent(server.app, 'reporter@akhbar.tv');
  const input: FollowInput = { ...personal, scope: 'system', action: 'suggest' };
  await post(reviewer, input).expect(403);
  const acceptedId = await create(owner, input);
  const rejectedId = await create(owner, { ...input, action: 'task', name: 'قاعدة مرفوضة' });
  const pending = (await desk(reviewer, 'system')).rules;
  const first = pending.find(rule => rule.id === acceptedId)!;
  const second = pending.find(rule => rule.id === rejectedId)!;
  expect(first).toMatchObject({ state: 'pending', canApprove: true });
  expect(second).toMatchObject({ state: 'pending', canApprove: true });
  await change(owner, acceptedId, first.version, 'approve').expect(403);
  await change(remote, acceptedId, first.version, 'approve').expect(403);
  wire('pending');
  expect(drainFollowRules(server.db)).toBe(0);
  const notices = () => server.db.listCollection('notifications').filter(row => row.d.userId === input.recipientId &&
    ['/wires/pending', '/wires/approved'].includes(row.d.linkUrl));
  expect(notices()).toHaveLength(0);
  await change(reviewer, rejectedId, second.version, 'reject').expect(200);
  await change(reviewer, acceptedId, first.version, 'approve').expect(200);
  const rules = (await desk(owner, 'system')).rules;
  expect(rules.find(rule => rule.id === acceptedId)?.state).toBe('active');
  expect(rules.find(rule => rule.id === rejectedId)?.state).toBe('rejected');
  const title = wire('approved');
  expect(drainFollowRules(server.db)).toBe(1);
  expect(notices()).toHaveLength(1);
  expect(notices()[0].d).toMatchObject({ linkUrl: '/wires/approved', message: title });
  expect(server.db.listCollection('tasks').some(row => row.d.title.includes(keyword))).toBe(false);
  patchUser('usr-2', { customPermissions: ['!tasks.create_assign', 'tasks.manage_automation'] });
  wire('revoked-approver');
  expect(drainFollowRules(server.db)).toBe(0);
  expect((await desk(owner, 'system')).rules.find(rule => rule.id === acceptedId)?.state).toBe('paused');
});
