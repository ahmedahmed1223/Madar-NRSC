import { afterAll, beforeAll, expect, it } from 'vitest';
import { episodeWindow } from '../../src/shared/schedule';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let owner: Awaited<ReturnType<typeof loginAgent>>;
let team: Awaited<ReturnType<typeof loginAgent>>;
let programs: Awaited<ReturnType<typeof loginAgent>>;
let otherStation: Awaited<ReturnType<typeof loginAgent>>;

const headers = { 'X-NRCS-Client': 'web' };
const path = (domain = 'news') => '/api/v1/editorial-ideas/' + domain;
const sourceId = 'wire-idea-bank-source';
const fields = { title: 'متابعة قرارات المجلس المحلي', angle: 'أثر القرار على المواصلات العامة', reason: 'تحتاج نتائج الاجتماع إلى متابعة ميدانية' };
const requestId = '90eaf59c-562b-4fb1-a372-d9d85c829af0';
const list = async (agent: typeof owner, domain = 'news') => (await agent.get(path(domain)).expect(200)).body.data;
const post = (agent: typeof owner, payload: object, domain = 'news') => agent.post(path(domain)).set(headers).send(payload);
const versioned = (idea: { id: string; version: number }) => ({ ideaId: idea.id, version: idea.version });
const source = () => ({ wireId: sourceId, version: server.db.getRow('wires', sourceId)!.v });

beforeAll(async () => {
  server = await createTestServer();
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', { ...settings.d, stations: [
    { id: 'gaza', name: 'غزة', linkedIds: ['beirut'] }, { id: 'beirut', name: 'بيروت', linkedIds: ['gaza'] },
  ] }, settings.p, null);
  for (const [id, stationId, departmentId, permissions] of [
    ['usr-2', 'gaza', 'newsroom', ['news.view', 'news.create', 'news.review', '!programs.view', '!programs.manage', '!rundown.view', '!episodes.view', '!episodes.create', '!episodes.edit']],
    ['usr-3', 'gaza', 'newsroom', ['news.view', 'news.review']],
    ['usr-4', 'gaza', 'production', ['news.view', 'news.review', 'episodes.create']],
    ['usr-5', 'beirut', 'newsroom', ['news.view', 'news.review']],
  ] as const) {
    const user = db.getRow('users', id)!;
    db.writeRow('users', id, { ...user.d, stationId, departmentId, customPermissions: permissions }, user.p, null);
  }
  db.writeRow('wires', sourceId, { id: sourceId, stationId: 'gaza', sourceId: 'manual',
    title: 'رصد اجتماع المجلس', sourceName: 'مرصد المجلس', summary: 'ملخص داخلي لا يلزم عرضه' }, 0, null);
  owner = await loginAgent(server.app, 'editor@akhbar.tv');
  team = await loginAgent(server.app, 'journalist@akhbar.tv');
  programs = await loginAgent(server.app, 'producer@akhbar.tv');
  otherStation = await loginAgent(server.app, 'presenter@akhbar.tv');
});
afterAll(() => server.close());

it('keeps ideas private until explicitly shared with the exact station and department', async () => {
  const ownerScope = (await list(owner)).scope;
  const create = { action: 'create', scope: ownerScope, requestId, ...fields, source: source() };
  await post(owner, { ...create, prompt: 'لا يحفظ الخادم نص الطلب' }).expect(400);
  await post(owner, { ...create, title: '<b>عنوان منسّق</b>' }).expect(400);
  await post(owner, { ...create, reason: 'س'.repeat(700) }).expect(400);
  await post(owner, { ...create, scope: { ...ownerScope, departmentId: 'production' } }).expect(409);
  const [a, b] = await Promise.all([post(owner, create).expect(200), post(owner, { ...create, requestId: requestId.toUpperCase() }).expect(200)]);
  const draft = a.body.data.idea;
  expect(a.body.data).toEqual(b.body.data);
  expect(draft).toMatchObject({ ...fields, visibility: 'private', status: 'candidate', version: 1, source: {
    wireId: sourceId, path: '/wires/' + sourceId, title: 'رصد اجتماع المجلس',
  } });
  await post(owner, { ...create, title: 'محتوى لطلب مختلف' }).expect(409);
  expect((await list(team)).ideas).toEqual([]);
  await team.get(path() + '/' + draft.id).expect(404);
  const published = (await post(owner, { action: 'visibility', scope: ownerScope, ...versioned(draft), visibility: 'team' }).expect(200)).body.data.idea;
  expect(published).toMatchObject({ version: 2, visibility: 'team' });
  expect((await list(team)).ideas).toMatchObject([{ id: published.id, canEdit: false, canDecide: true }]);
  expect((await list(programs)).ideas).toEqual([]);
  expect((await list(otherStation)).ideas).toEqual([]);
  await otherStation.get(path() + '/' + draft.id).expect(404);
  await post(team, { action: 'visibility', scope: (await list(team)).scope, ...versioned(published), visibility: 'private' }).expect(403);
  const generic = await owner.get('/api/v1/data').expect(200);
  expect(generic.body.collections.editorialIdeas).toEqual([]);
  const genericWrite = await otherStation.post('/api/v1/data/sync').set(headers).send({ ops: [
    { c: 'editorialIdeas', id: draft.id, op: 'upsert', baseV: published.version, d: { ...fields, status: 'accepted' } },
    { c: 'editorialIdeas', id: draft.id, op: 'upsert', baseV: 1, d: { ...fields, status: 'accepted' } },
    { c: 'editorialIdeas', id: draft.id, op: 'delete', baseV: published.version },
  ] }).expect(200);
  for (const result of genericWrite.body.results) {
    expect(result).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(result).not.toHaveProperty('current');
    expect(result).not.toHaveProperty('row');
  }
});

it('uses the wire receipt for one draft, preserves the final decision, and hides a revoked source', async () => {
  const { scope, ideas: [idea] } = await list(owner);
  const teamScope = (await list(team)).scope;
  const before = server.db.listCollection('news').length;
  const tasks = server.db.listCollection('tasks').length;
  const command = (action: string, state: { id: string; version: number }) => post(team, {
    action: 'decide', decision: action, scope: teamScope, ...versioned(state),
  });
  const deferred = (await command('defer', idea).expect(200)).body.data.idea;
  expect(deferred.status).toBe('deferred');
  await command('accept', idea).expect(409);
  const rejected = (await command('reject', deferred).expect(200)).body.data.idea;
  expect(rejected.status).toBe('rejected');
  expect(server.db.listCollection('news')).toHaveLength(before);
  const accepted = (await command('accept', rejected).expect(200)).body.data.idea;
  expect(accepted.status).toBe('accepted');

  await post(team, { action: 'convert', scope: teamScope, ...versioned(accepted) }).expect(403);
  const convert = () => post(owner, { action: 'convert', scope, ...versioned(accepted) }).expect(200);
  const [first, retry] = await Promise.all([convert(), convert()]);
  expect(first.body.data).toEqual(retry.body.data);
  const receipt = retry.body.data.idea.draft;
  const stored = server.db.getRow('news', receipt.id)!;
  expect(stored.d).toMatchObject({ title: fields.title, status: 'DRAFT', content: '', summary: '', isBreaking: false, wireId: sourceId });
  expect(stored.d.internalNotes).toContain(fields.angle);
  expect(stored.d).not.toHaveProperty('scheduledDate');
  expect(stored.d).not.toHaveProperty('publishDate');
  expect(server.db.listCollection('news')).toHaveLength(before + 1);
  expect(server.db.listCollection('tasks')).toHaveLength(tasks);
  const wireIdea = await owner.get('/api/v1/wires/' + sourceId + '/editorial-idea').expect(200);
  expect(wireIdea.body.data.receipt.draftId).toBe(stored.id);
  expect((await list(team)).ideas[0]).not.toHaveProperty('draft');

  const wire = server.db.getRow('wires', sourceId)!;
  server.db.writeRow('wires', sourceId, { ...wire.d, stationId: 'beirut', deletedAt: new Date().toISOString() }, wire.p, null);
  expect((await list(team)).ideas).toEqual([]);
  await owner.get(path() + '/' + accepted.id).expect(404);
});

it('separates programme permissions and records decisions without scheduling a programme', async () => {
  const scope = (await list(programs, 'programmes')).scope;
  await owner.get(path('programmes')).expect(404);
  const draft = (await post(programs, { action: 'create', scope, requestId, ...fields }, 'programmes').expect(200)).body.data.idea;
  const before = server.db.listCollection('episodes');
  const accepted = (await post(programs, {
    action: 'decide', decision: 'accept', scope, ...versioned(draft),
  }, 'programmes').expect(200)).body.data.idea;
  expect(accepted.status).toBe('accepted');
  await post(programs, { action: 'convert', scope, ...versioned(accepted) }, 'programmes').expect(409);
  expect(server.db.listCollection('episodes')).toEqual(before);
});

it('resets a changed idea for review and removes team access after permission revocation or unsharing', async () => {
  const scope = (await list(owner)).scope;
  const teamScope = (await list(team)).scope;
  const saved = (await post(owner, { action: 'create', scope,
    requestId: '90eaf59c-562b-4fb1-a372-d9d85c829af1', ...fields,
  }).expect(200)).body.data.idea;
  const shared = (await post(owner, { action: 'visibility', scope, ...versioned(saved), visibility: 'team' }).expect(200)).body.data.idea;
  const accepted = (await post(team, { action: 'decide', scope: teamScope, ...versioned(shared), decision: 'accept' }).expect(200)).body.data.idea;
  const changed = (await post(owner, { action: 'edit', scope, ...versioned(accepted), ...fields,
    angle: 'الأثر على مواعيد التنقل في الأحياء السكنية',
  }).expect(200)).body.data.idea;
  expect(changed.status).toBe('candidate');
  expect(changed).not.toHaveProperty('decision');
  await post(team, { action: 'decide', scope: teamScope, ...versioned(accepted), decision: 'reject' }).expect(409);

  const user = server.db.getRow('users', 'usr-3')!;
  try {
    server.db.writeRow('users', user.id, { ...user.d, customPermissions: ['!news.view'] }, user.p, null);
    await team.get(path() + '/' + changed.id).expect(404);
    await post(team, { action: 'decide', scope: teamScope, ...versioned(changed), decision: 'accept' }).expect(404);
  } finally {
    server.db.writeRow('users', user.id, user.d, user.p, null);
  }
  await post(owner, { action: 'visibility', scope, ...versioned(changed), visibility: 'private' }).expect(200);
  await team.get(path() + '/' + changed.id).expect(404);
});

it('uses a draft previously created in the source screen without overwriting it or recreating a deleted draft', async () => {
  const wireId = 'wire-idea-bank-direct-first';
  server.db.writeRow('wires', wireId, { id: wireId, stationId: 'gaza', sourceId: 'manual',
    title: 'متابعة المواصلات', sourceName: 'مرصد المجلس' }, 0, null);
  const url = '/api/v1/wires/' + wireId + '/editorial-idea';
  const { data: review } = (await owner.get(url).expect(200)).body;
  const { data: receipt } = (await owner.post(url).set(headers).send({
    scope: review.scope, sourceVersion: review.sourceVersion,
  }).expect(200)).body;
  const oldDraft = server.db.getRow('news', receipt.draftId)!;

  const scope = (await list(owner)).scope;
  const saved = (await post(owner, { action: 'create', scope, ...fields,
    requestId: '90eaf59c-562b-4fb1-a372-d9d85c829af2', source: { wireId, version: review.sourceVersion },
  }).expect(200)).body.data.idea;
  const accepted = (await post(owner, { action: 'decide', scope, ...versioned(saved), decision: 'accept' }).expect(200)).body.data.idea;
  const command = { action: 'convert', scope, ...versioned(accepted) };
  const converted = (await post(owner, command).expect(200)).body.data.idea;
  expect(converted.draft.id).toBe(receipt.draftId);
  expect(server.db.getRow('news', receipt.draftId)).toEqual(oldDraft);
  server.db.writeRow('news', receipt.draftId, { ...oldDraft.d, deletedAt: new Date().toISOString() }, oldDraft.p, null);
  const before = server.db.currentRev();
  await post(owner, command).expect(409);
  const visible = (await owner.get(path() + '/' + accepted.id).expect(200)).body.data.idea;
  expect(visible.converted).toBe(true);
  expect(visible).not.toHaveProperty('draft');
  expect(server.db.currentRev()).toBe(before);
});

it('converts an accepted independent news idea only after explicit confirmation and never creates a second draft', async () => {
  const { db } = server;
  const scope = (await list(owner)).scope;
  const saved = (await post(owner, { action: 'create', scope, ...fields,
    requestId: '90eaf59c-562b-4fb1-a372-d9d85c829af3',
  }).expect(200)).body.data.idea;
  function convert(idea: { id: string; version: number }, confirmed?: boolean) {
    return post(owner, { action: 'convert', scope, ...versioned(idea), confirmed });
  }
  const start = db.listCollection('news').length;
  const ready = db.listCollection('onAir');
  await convert(saved, true).expect(409);
  const accepted = (await post(owner, {
    action: 'decide', scope, ...versioned(saved), decision: 'accept',
  }).expect(200)).body.data.idea;
  expect(accepted).toMatchObject({ status: 'accepted', canConvert: true });
  expect(db.listCollection('news')).toHaveLength(start);
  await convert(accepted).expect(400);
  await convert(saved, true).expect(409);
  expect(db.listCollection('news')).toHaveLength(start);

  const [first, retry] = await Promise.all([convert(accepted, true).expect(200), convert(accepted, true).expect(200)]);
  expect(first.body.data).toEqual(retry.body.data);
  const converted = first.body.data.idea;
  expect(converted).toMatchObject({ converted: true, canConvert: false });
  const draft = db.getRow('news', converted.draft.id)!;
  expect(draft.d).toMatchObject({ title: fields.title, status: 'DRAFT', authorId: 'usr-2', stationId: 'gaza',
    sourceId: '', eventDate: '', summary: '', content: '', isBreaking: false });
  expect(draft.d.internalNotes).toContain(fields.angle);
  expect(draft.d.internalNotes).toContain(fields.reason);
  for (const key of ['wireId', 'sourceName', 'publishedAt', 'publishDate', 'scheduledDate', 'approvedAt']) expect(draft.d).not.toHaveProperty(key);
  expect(db.listCollection('news')).toHaveLength(start + 1);
  expect(db.listCollection('onAir')).toEqual(ready);

  const user = db.getRow('users', 'usr-2')!;
  try {
    db.writeRow('users', user.id, { ...user.d, customPermissions: [...user.d.customPermissions, '!news.create'] }, user.p, null);
    await convert(accepted, true).expect(403);
  } finally {
    db.writeRow('users', user.id, user.d, user.p, null);
  }
  db.writeRow('news', draft.id, { ...draft.d, deletedAt: new Date().toISOString() }, draft.p, null);
  const before = db.currentRev();
  await convert(accepted, true).expect(409);
  expect(db.currentRev()).toBe(before);
});

it('enforces the workspace screen policy on list, direct read and a previously authorized write', async () => {
  const { db } = server;
  for (const [agent, userId, domain] of [[owner, 'usr-2', 'news'], [programs, 'usr-4', 'programmes']] as const) {
    const scope = (await list(agent, domain)).scope;
    const idea = (await post(agent, { action: 'create', scope, ...fields,
      requestId: '90eaf59c-562b-4fb1-a372-d9d85c829af4',
    }, domain).expect(200)).body.data.idea;
    const user = db.getRow('users', userId)!;
    const role = db.listCollection('roles').find(row => row.d.roleCode === user.d.role)!;
    try {
      db.writeRow('roles', role.id, { ...role.d, screens: ['tasks'] }, role.p, null);
      const before = db.currentRev();
      await agent.get(path(domain)).expect(404);
      await agent.get(path(domain) + '/' + idea.id).expect(404);
      await post(agent, { action: 'edit', scope, ...versioned(idea), ...fields }, domain).expect(404);
      await post(agent, { action: 'decide', decision: 'accept', scope, ...versioned(idea) }, domain).expect(404);
      expect(db.currentRev()).toBe(before);
    } finally {
      db.writeRow('roles', role.id, role.d, role.p, null);
    }
  }
});

it('converts to an unscheduled episode only for the confirmed current programme choice', async () => {
  const { db } = server;
  const original = db.getRow('programs', 'prg-2')!;
  const own = db.writeRow('programs', original.id, { ...original.d, stationId: 'gaza', status: 'ACTIVE' }, original.p, null);
  const outside = db.writeRow('programs', 'idea-bank-foreign-programme', { ...own.d, id: 'idea-bank-foreign-programme',
    name: 'برنامج لا يخص هذه المحطة', stationId: 'beirut' }, 0, null);
  const scope = (await list(programs, 'programmes')).scope;
  const saved = (await post(programs, { action: 'create', scope, ...fields,
    requestId: '90eaf59c-562b-4fb1-a372-d9d85c829af5',
  }, 'programmes').expect(200)).body.data.idea;
  const accepted = (await post(programs, { action: 'decide', decision: 'accept', scope, ...versioned(saved) }, 'programmes').expect(200)).body.data.idea;
  expect(accepted.canConvert).toBe(true);
  const selection = { programId: own.id, programVersion: own.v, seasonNumber: 3, episodeNumber: 34 };
  const command = { action: 'convert', scope, ...versioned(accepted), programme: selection };
  const before = db.listCollection('episodes');
  const air = db.listCollection('onAir');
  const bookings = db.listCollection('bookings');
  await post(programs, command, 'programmes').expect(400);
  await post(programs, { ...command, confirmed: true, programme: { ...selection, programVersion: own.v - 1 } }, 'programmes').expect(409);
  const denied = await post(programs, { ...command, confirmed: true,
    programme: { ...selection, programId: outside.id, programVersion: outside.v },
  }, 'programmes').expect(404);
  expect(JSON.stringify(denied.body)).not.toContain(outside.d.name);
  expect(db.listCollection('episodes')).toEqual(before);
  const convert = () => post(programs, { ...command, confirmed: true }, 'programmes').expect(200);
  const [first, retry] = await Promise.all([convert(), convert()]);
  expect(first.body.data).toEqual(retry.body.data);
  const draft = first.body.data.idea.draft;
  const episode = db.getRow('episodes', draft.id)!;
  expect(draft.path).toBe('/episodes/' + episode.id);
  expect(episode.d).toMatchObject({ status: 'PLANNING', stationId: 'gaza', programId: own.id,
    programName: own.d.name, title: fields.title, brief: { idea: fields.title, angle: fields.angle },
    seasonNumber: 3, episodeNumber: 34, broadcastDate: '', recordingDate: '', startTime: '', endTime: '', studioName: '', rundown: [],
  });
  expect(episodeWindow(episode.d)).toBeNull();
  expect(episode.d.description).toContain(fields.reason);
  expect(db.listCollection('episodes')).toHaveLength(before.length + 1);
  expect(db.listCollection('onAir')).toEqual(air);
  expect(db.listCollection('bookings')).toEqual(bookings);

  await post(programs, { ...command, confirmed: true, programme: { ...selection, episodeNumber: 35 } }, 'programmes').expect(409);
  expect(db.listCollection('episodes')).toHaveLength(before.length + 1);
});
