import { pngFixture } from '../uploadFixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';
import { dmChannel, groupChannel, messageEntryPath, stationChannel } from '../../src/shared/chat';

let server: Awaited<ReturnType<typeof createTestServer>>;
const H = { 'X-NRCS-Client': 'web' };
const sync = (agent: request.Agent, ops: any[]) => agent.post('/api/v1/data/sync').set(H).send({ ops });
const send = (agent: request.Agent, id: string, d: Record<string, unknown>) => sync(agent, [{ c: 'messages', op: 'upsert', id, d: { id, ...d } }]);
const visible = async (agent: request.Agent, collection: string) => ((await agent.get('/api/v1/data')).body.collections[collection] || []).map((r: any) => r.d);
const upload = (agent: request.Agent, name: string, type: string, body: string | Buffer) => agent.post('/api/v1/chat/upload').set(H).set('Content-Type', type).set('X-File-Name', encodeURIComponent(name)).send(typeof body === 'string' ? Buffer.from(body) : body);

it('shares public announcement pins and prevents changing them outside the authorized channel', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
  const messageId = 'msg-public-announcement';
  expect((await send(admin, messageId, { channel: 'general', text: 'تحديث موعد المناوبة' })).body.results[0].ok).toBe(true);
  const pin = (agent: request.Agent, channel: string, remove = false) => agent.post('/api/v1/chat/pin').set(H).send({ channel, messageId, remove });
  await pin(journalist, 'general').expect(403);
  await pin(admin, 'field').expect(404);
  await pin(admin, 'general').expect(200);
  expect(await visible(journalist, 'chatPins')).toContainEqual({ id: 'general', messageId, excerpt: 'تحديث موعد المناوبة' });
  await pin(admin, 'general', true).expect(200);
  expect(await visible(journalist, 'chatPins')).toEqual([]);
});

let editor: request.Agent; // usr-2
let journalist: request.Agent; // usr-3
let reporter: request.Agent; // usr-6
let viewer: request.Agent; // usr-9

beforeAll(async () => {
  server = await createTestServer();
  editor = await loginAgent(server.app, 'editor@akhbar.tv');
  journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
  reporter = await loginAgent(server.app, 'reporter@akhbar.tv');
  viewer = await loginAgent(server.app, 'trainee@akhbar.tv');
});
afterAll(() => server.close());

it('searches four accessible channels without revealing private conversations', async () => {
  const channels = ['general', 'field', dmChannel('usr-2', 'usr-3'), groupChannel('shown'), groupChannel('hidden'), dmChannel('usr-3', 'usr-6')];
  channels.forEach((channel, i) => {
    const id = 'across-' + i;
    server.db.writeRow('messages', id, { id, channel, text: 'حوارالتسليم', timestamp: new Date().toISOString(), to: i === 3 ? ['usr-2'] : ['usr-3'] }, 0, null);
  });
  try {
    const page = await editor.get('/api/v1/chat/search').query({ scope: 'all', q: 'حوارالتسليم' }).expect(200);
    expect(page.body.messages.map((message: {channel: string}) => message.channel).sort()).toEqual(channels.slice(0, 4).sort());
  } finally {
    channels.forEach((_, i) => server.db.deleteRow('messages', 'across-' + i, null));
  }
});

it('opens older private messages independently and shares reactions and pins only with participants', async () => {
  const channel = dmChannel('usr-3', 'usr-6');
  const messageIds = ['msg-night-01', 'msg-night-02', 'msg-night-03'];
  for (const id of messageIds) {
    server.db.writeRow('messages', id, {
      id, channel, text: 'متابعة مناوبة سابقة', userId: 'usr-3', to: ['usr-3', 'usr-6'],
      timestamp: '2026-11-25T08:00:00.000Z',
    }, 0, 'usr-3');
  }
  const entry = (agent: request.Agent, id: string) => agent.get('/api/v1/chat/entry/' + id).query({ channel });
  for (const id of messageIds) {
    const response = await entry(reporter, id).expect(200);
    expect(response.body.data.map((message: { id: string }) => message.id)).toEqual(messageIds);
    expect(response.headers['cache-control']).toContain('no-store');
  }
  await entry(editor, messageIds[1]).expect(404);
  const reaction = (agent: request.Agent, value: string | null) =>
    agent.put('/api/v1/chat/entry/' + messageIds[1] + '/reaction').set(H).send({ channel, reaction: value });
  await reaction(editor, 'like').expect(404);
  await reaction(reporter, 'unknown').expect(400);
  await reaction(reporter, 'like').expect(200);
  await reaction(reporter, 'like').expect(200);
  await reaction(journalist, 'heart').expect(200);
  expect((await entry(reporter, messageIds[1])).body.data[1].reactions).toEqual({ 'usr-3': 'heart', 'usr-6': 'like' });
  await reaction(reporter, null).expect(200);
  expect((await entry(journalist, messageIds[1])).body.data[1].reactions).toEqual({ 'usr-3': 'heart' });

  const pin = (agent: request.Agent, id: string, remove = false) =>
    agent.post('/api/v1/chat/pin').set(H).send({ channel, messageId: id, remove });
  await pin(editor, messageIds[1]).expect(404);
  await pin(reporter, messageIds[1]).expect(200);
  expect(await visible(journalist, 'chatPins')).toEqual(expect.arrayContaining([expect.objectContaining({ id: channel, messageId: messageIds[1] })]));
  expect((await visible(editor, 'chatPins')).some((row: { id: string }) => row.id === channel)).toBe(false);
  const since = (await editor.get('/api/v1/data')).body.rev;
  await pin(journalist, messageIds[2]).expect(200);
  await pin(reporter, messageIds[1], true).expect(409);
  const participantRev = (await reporter.get('/api/v1/data')).body.rev;
  await pin(journalist, messageIds[2], true).expect(200);
  const participant = (await reporter.get('/api/v1/data/changes').query({ since: participantRev }).expect(200)).body;
  const unpinned = participant.changes.find((row: { c: string; id: string }) => row.c === 'chatPins' && row.id === channel);
  expect(unpinned).toMatchObject({ deleted: true });
  expect(unpinned.d).toBeUndefined();
  const observer = (await editor.get('/api/v1/data/changes').query({ since }).expect(200)).body;
  expect(observer.changes.some((row: { c: string; id: string }) => row.c === 'chatPins' && row.id === channel)).toBe(false);
});

it('accepts a local sticker and refuses forged reactions or unregistered stickers', async () => {
  const ok = (await send(journalist, 'msg-sticker-handoff', {
    channel: dmChannel('usr-3', 'usr-9'), text: '', stickerId: 'received', reactions: { 'usr-9': 'like' },
  })).body.results[0];
  expect(ok.ok).toBe(true);
  expect(server.db.getRow('messages', 'msg-sticker-handoff')?.d).toMatchObject({ stickerId: 'received' });
  expect(server.db.getRow('messages', 'msg-sticker-handoff')?.d.reactions).toBeUndefined();
  expect((await send(journalist, 'msg-sticker-unregistered', {
    channel: 'general', text: '', stickerId: 'https://example.test/arbitrary-file',
  })).body.results[0].ok).toBe(false);
});

describe('message changes', () => {
  const channel = dmChannel('usr-2', 'usr-6');
  const url = (id: string) => '/api/v1/chat/entry/' + id + '/content';
  const edit = (agent: request.Agent, id: string, text: string, expectedEditedAt: string | null = null) =>
    agent.put(url(id)).set(H).send({ channel, text, expectedEditedAt });
  const withdraw = (agent: request.Agent, id: string, expectedEditedAt: string | null = null) =>
    agent.delete(url(id)).set(H).send({ channel, expectedEditedAt });

  it('edits only as the sender, preserves routing and pins, and rejects a stale competing edit', async () => {
    const id = 'msg-edit-once';
    await send(editor, id, { channel, text: 'original text', removedAt: 'forged', editedAt: 'forged' });
    const row = server.db.getRow('messages', id)!;
    await edit(reporter, id, 'unauthorized').expect(403);
    await edit(journalist, id, 'unavailable').expect(404);
    await reporter.post('/api/v1/chat/pin').set(H).send({ channel, messageId: id, remove: false }).expect(200);
    const edited = (await edit(editor, id, ' corrected caption ').expect(200)).body.data;
    expect(edited).toMatchObject({ id, channel, text: 'corrected caption', timestamp: row.d.timestamp,
      userId: 'usr-2', to: ['usr-2', 'usr-6'], editedAt: expect.any(String) });
    expect(edited.removedAt).toBeUndefined();
    expect(row.d.editedAt).toBeUndefined();
    expect(row.d.removedAt).toBeUndefined();
    expect(server.db.getRow('chatPins', channel)?.d.excerpt).toBe('corrected caption');
    const revision = server.db.currentRev();
    expect((await edit(editor, id, 'corrected caption').expect(200)).body.data).toEqual(edited);
    expect(server.db.currentRev()).toBe(revision);
    await edit(editor, id, 'stale content').expect(409);
    await withdraw(editor, id).expect(409);
    expect(server.db.getRow('messages', id)?.d.text).toBe('corrected caption');
    const logs = server.db.listCollection('auditLogs').map(item => item.d).filter(item => item.targetId === id);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ actionType: 'CHAT_MESSAGE_EDIT', userId: 'usr-2' });
    expect(JSON.stringify(logs)).not.toContain('corrected caption');
    expect((await withdraw(editor, id, edited.editedAt).expect(200)).body.data).toMatchObject({ editedAt: edited.editedAt, text: '' });
  });

  it('withdraws the content and attachment access, unpins it, and returns the same tombstone on retry', async () => {
    const id = 'msg-withdraw-once';
    const file = (await upload(editor, 'private-fixture.png', 'image/png', pngFixture).expect(201)).body.data;
    await send(editor, id, { channel, text: 'sensitive preview', isUrgent: true,
      attachments: [{ id: file.id }], ref: { kind: 'news', id: 'news-1', title: 'private link' } });
    await reporter.get('/api/v1/chat/files/' + file.id).expect(200);
    await reporter.put('/api/v1/chat/entry/' + id + '/reaction').set(H).send({ channel, reaction: 'like' }).expect(200);
    await editor.post('/api/v1/chat/pin').set(H).send({ channel, messageId: id, remove: false }).expect(200);
    const before = server.db.getRow('messages', id)!.d;
    const tombstone = (await withdraw(editor, id).expect(200)).body.data;
    expect(tombstone).toMatchObject({ id, channel, text: '', userId: 'usr-2', to: ['usr-2', 'usr-6'],
      timestamp: before.timestamp, removedAt: expect.any(String) });
    for (const key of ['attachments', 'ref', 'reactions', 'stickerId', 'isUrgent']) {
      expect(tombstone[key]).toBeUndefined();
    }
    expect(server.db.getRow('chatPins', channel)).toBeNull();
    const preview = server.db.listCollection('notifications').map(item => item.d)
      .find(item => item.linkUrl === messageEntryPath(channel, id));
    expect(preview).toMatchObject({ message: 'سُحبت الرسالة', isRead: true, linkUrl: messageEntryPath(channel, id) });
    await reporter.get('/api/v1/chat/files/' + file.id).expect(404);
    await reporter.put('/api/v1/chat/entry/' + id + '/reaction').set(H).send({ channel, reaction: 'like' }).expect(404);
    await editor.post('/api/v1/chat/pin').set(H).send({ channel, messageId: id, remove: false }).expect(404);
    await edit(editor, id, 'restore attempt').expect(409);
    const opened = await reporter.get('/api/v1/chat/entry/' + id).query({ channel }).expect(200);
    expect(opened.body.data).toContainEqual(tombstone);
    expect((await reporter.get('/api/v1/chat/search').query({ channel, q: 'sensitive preview' }).expect(200)).body.messages).toEqual([]);
    const rev = server.db.currentRev();
    expect((await withdraw(editor, id).expect(200)).body.data).toEqual(tombstone);
    expect(server.db.currentRev()).toBe(rev);
  });

  it('rejects a former group member even when that sender was in the original message audience', async () => {
    const id = 'msg-former-member';
    const groupId = 'cnv-edit-former-member';
    const group = groupChannel(groupId);
    server.db.writeRow('conversations', groupId, {
      id: groupId, name: 'Test channel', ownerId: 'usr-3', memberIds: ['usr-3'],
    }, 0, 'usr-3');
    try {
      server.db.writeRow('messages', id, { id, channel: group, userId: 'usr-2', to: ['usr-2', 'usr-3'],
        text: 'original', timestamp: new Date().toISOString() }, 0, 'usr-2');
      await editor.put(url(id)).set(H).send({ channel: group, text: 'revised', expectedEditedAt: null }).expect(404);
      await editor.delete(url(id)).set(H).send({ channel: group, expectedEditedAt: null }).expect(404);
      expect(server.db.getRow('messages', id)?.d.text).toBe('original');
    } finally {
      server.db.deleteRow('conversations', groupId, 'usr-3');
      server.db.deleteRow('messages', id, 'usr-2');
    }
  });

  it('uses the latest policy and the original sent time for both edit and withdrawal', async () => {
    const id = 'msg-window';
    const settings = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('messages', id, { id, channel, userId: 'usr-2', to: ['usr-2', 'usr-6'],
      text: 'original', timestamp: new Date(Date.now() - 31 * 60_000).toISOString() }, 0, 'usr-2');
    await edit(editor, id, 'expired').expect(403);
    await withdraw(editor, id).expect(403);
    try {
      server.db.writeRow('settings', 'singleton', { ...settings.d, messageChangeMinutes: 60 }, settings.p, null);
      const { editedAt } = (await edit(editor, id, 'permitted').expect(200)).body.data;
      server.db.writeRow('settings', 'singleton', { ...settings.d, messageChangeMinutes: 0 }, settings.p, null);
      await edit(editor, id, 'disabled', editedAt).expect(403);
      await withdraw(editor, id, editedAt).expect(403);
    } finally {
      server.db.writeRow('settings', 'singleton', settings.d, settings.p, null);
    }
  });
});

describe('direct messages', () => {
  const channel = dmChannel('usr-2', 'usr-3');

  it('reach the two people only, with the author stamped by the server', async () => {
    const sent = await send(editor, 'msg-dm-1', { channel, text: ' هل وصلت الشهادة؟ ', userId: 'usr-9', userName: 'مزيف', to: ['usr-6'] });
    expect(sent.body.results[0].ok).toBe(true);
    const row = server.db.getRow('messages', 'msg-dm-1')!.d;
    expect(row).toMatchObject({ text: 'هل وصلت الشهادة؟', userId: 'usr-2', to: ['usr-2', 'usr-3'] });
    expect(row.userName).not.toBe('مزيف');

    expect((await visible(journalist, 'messages')).some((m: any) => m.id === 'msg-dm-1')).toBe(true);
    expect((await visible(reporter, 'messages')).some((m: any) => m.id === 'msg-dm-1')).toBe(false);
    // Later changes are filtered the same way.
    const since = (await reporter.get('/api/v1/data')).body.rev;
    await send(journalist, 'msg-dm-2', { channel, text: 'نعم، وصلت' });
    expect((await reporter.get(`/api/v1/data/changes?since=${since}`)).body.changes.some((r: any) => r.id === 'msg-dm-2')).toBe(false);
    expect((await editor.get(`/api/v1/data/changes?since=${since}`)).body.changes.some((r: any) => r.id === 'msg-dm-2')).toBe(true);
  });

  it('cannot be posted into by a third person, or to someone who is not there', async () => {
    expect((await send(reporter, 'msg-dm-x', { channel, text: 'تطفل' })).body.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect((await send(editor, 'msg-dm-y', { channel: dmChannel('usr-2', 'usr-none'), text: 'x' })).body.results[0].ok).toBe(false);
    expect((await send(editor, 'msg-dm-z', { channel: 'SECRET', text: 'x' })).body.results[0].ok).toBe(false);
  });

  it('notify the other person once per conversation until they read it', async () => {
    const mine = () => server.db.listCollection('notifications').map((r) => r.d).filter((n) =>
      n.userId === 'usr-3' && n.linkUrl.startsWith('/messages/' + encodeURIComponent(channel) + '/entry/'));
    expect(mine()).toHaveLength(1);
    expect(mine()[0]).toMatchObject({ category: 'message', linkUrl: messageEntryPath(channel, 'msg-dm-1') });
    expect(mine()[0].title).toContain('رسالة من');
    await send(editor, 'msg-dm-3', { channel, text: 'رسالة ثانية' });
    expect(mine()).toHaveLength(1);
    // An urgent message always gets through.
    await send(editor, 'msg-dm-urgent', { channel, text: 'الضيف اعتذر', isUrgent: true });
    expect(mine()).toHaveLength(2);
    expect(mine().some((n) => n.urgent && n.linkUrl === messageEntryPath(channel, 'msg-dm-urgent'))).toBe(true);
  });

  it('stay immutable', async () => {
    const row = server.db.getRow('messages', 'msg-dm-1')!;
    expect((await sync(editor, [{ c: 'messages', op: 'upsert', id: 'msg-dm-1', d: { ...row.d, text: 'معدّلة' }, baseV: row.v }])).body.results[0].ok).toBe(false);
    expect((await sync(editor, [{ c: 'messages', op: 'delete', id: 'msg-dm-1' }])).body.results[0].ok).toBe(false);
  });

  it('does not attach private records to rejected synchronization results', async () => {
    const row = server.db.getRow('messages', 'msg-dm-1')!;
    const ops = [
      { c: 'messages', op: 'delete', id: row.id },
      { c: 'messages', op: 'upsert', id: row.id, baseV: row.v - 1, d: { channel, text: 'مسودة محلية' } },
    ];
    const rejected = (await sync(reporter, ops)).body.results;
    expect(rejected).toHaveLength(2);
    for (const result of rejected) {
      expect(result).toMatchObject({ ok: false, code: 'FORBIDDEN' });
      expect(result.current).toBeUndefined();
    }
    const permittedConflict = (await sync(editor, [ops[1]])).body.results[0];
    expect(permittedConflict).toMatchObject({ ok: false, code: 'CONFLICT', current: { id: row.id, v: row.v } });
  });
});

describe('groups', () => {
  const group = (extra: Record<string, unknown> = {}) => ({ c: 'conversations', op: 'upsert', id: 'cnv-1', d: { id: 'cnv-1', name: ' تغطية غزة ', memberIds: ['usr-2', 'usr-3'], ownerId: 'usr-9', ...extra } });

  it('are created by people allowed to and seen by members only', async () => {
    expect((await sync(viewer, [{ ...group(), d: { ...group().d, memberIds: ['usr-9', 'usr-3'] } }])).body.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect((await sync(editor, [group()])).body.results[0].ok).toBe(true);
    expect(server.db.getRow('conversations', 'cnv-1')!.d).toMatchObject({ name: 'تغطية غزة', ownerId: 'usr-2' });
    expect((await visible(journalist, 'conversations')).map((c: any) => c.id)).toEqual(['cnv-1']);
    expect(await visible(reporter, 'conversations')).toEqual([]);
  });

  it('carry messages to the people who were members when they were sent', async () => {
    const channel = groupChannel('cnv-1');
    expect((await send(reporter, 'msg-g-x', { channel, text: 'لست عضواً' })).body.results[0].ok).toBe(false);
    expect((await send(journalist, 'msg-g-1', { channel, text: 'قبل انضمام المراسلة' })).body.results[0].ok).toBe(true);
    expect(server.db.getRow('messages', 'msg-g-1')!.d.to).toEqual(['usr-2', 'usr-3']);
    const pin = (agent: request.Agent, remove = false) => agent.post('/api/v1/chat/pin').set(H).send({ channel, messageId: 'msg-g-1', remove });
    await pin(journalist).expect(403);
    await pin(editor).expect(200);
    expect((await visible(journalist, 'chatPins')).some((item: { id: string }) => item.id === channel)).toBe(true);

    // The owner adds the reporter: she reads what comes next, not what came before.
    const row = server.db.getRow('conversations', 'cnv-1')!;
    expect((await sync(journalist, [{ c: 'conversations', op: 'upsert', id: 'cnv-1', d: { ...row.d, memberIds: [...row.d.memberIds, 'usr-6'] }, baseV: row.v }])).body.results[0].ok).toBe(false);
    expect((await sync(editor, [{ c: 'conversations', op: 'upsert', id: 'cnv-1', d: { ...row.d, memberIds: [...row.d.memberIds, 'usr-6'] }, baseV: row.v }])).body.results[0].ok).toBe(true);
    await send(editor, 'msg-g-2', { channel, text: 'أهلاً بالمراسلة' });
    const hers = (await visible(reporter, 'messages')).filter((m: any) => m.channel === channel).map((m: any) => m.id);
    expect(hers).toEqual(['msg-g-2']);
    expect((await visible(reporter, 'chatPins')).some((item: { id: string }) => item.id === channel)).toBe(false);
    await reporter.get('/api/v1/chat/entry/msg-g-1').query({ channel }).expect(404);
    await pin(editor, true).expect(200);
    const note = server.db.listCollection('notifications').map((r) => r.d).find((n) => n.userId === 'usr-6' && String(n.linkUrl).startsWith('/messages/'));
    expect(note.title).toContain('تغطية غزة');
  });

  it('tell a removed member\'s browser that the group is gone', async () => {
    const since = (await reporter.get('/api/v1/data')).body.rev;
    const row = server.db.getRow('conversations', 'cnv-1')!;
    expect((await sync(editor, [{ c: 'conversations', op: 'upsert', id: 'cnv-1', d: { ...row.d, memberIds: row.d.memberIds.filter((id: string) => id !== 'usr-6') }, baseV: row.v }])).body.results[0].ok).toBe(true);
    const change = (await reporter.get(`/api/v1/data/changes?since=${since}`)).body.changes.find((r: any) => r.id === 'cnv-1');
    expect(change).toMatchObject({ c: 'conversations', deleted: true });
    expect(change.d).toBeUndefined();
    // Rows of other private collections never travel to people who may not read them.
    const others = (await reporter.get(`/api/v1/data/changes?since=0`)).body;
    expect(others.reset || !others.changes.some((r: any) => r.c === 'messages' && String(r.d?.channel).startsWith('dm:usr-2:usr-3'))).toBe(true);
  });

  it('enforces delegated managers and stamps transferred ownership', async () => {
    const id = 'cnv-delegated';
    const update = async (agent: any, changes: any) => {
      const row = server.db.getRow('conversations', id)!;
      return (await sync(agent, [{ c: 'conversations', op: 'upsert', id, baseV: row.v, d: { ...row.d, ...changes } }])).body.results[0];
    };
    expect((await sync(editor, [{ c: 'conversations', op: 'upsert', id, d: { id, name: 'Delegated', memberIds: ['usr-2', 'usr-3', 'usr-6'], adminIds: ['usr-3'] } }])).body.results[0].ok).toBe(true);
    expect((await update(reporter, { adminIds: ['usr-3', 'usr-6'] })).ok).toBe(false);
    expect((await update(journalist, { name: 'Renamed by manager' })).ok).toBe(true);
    expect((await update(journalist, { ownerId: 'usr-3' })).ok).toBe(false);
    expect((await update(journalist, { adminIds: ['usr-3', 'usr-6'] })).ok).toBe(false);
    expect((await update(journalist, { memberIds: ['usr-3', 'usr-6'] })).ok).toBe(false);
    expect((await update(editor, { ownerId: 'usr-6', ownerName: 'Forged' })).ok).toBe(true);
    expect(server.db.getRow('conversations', id)!.d).toMatchObject({ ownerId: 'usr-6' });
    expect(server.db.getRow('conversations', id)!.d.ownerName).not.toBe('Forged');
    expect((await update(editor, { adminIds: ['usr-2'] })).ok).toBe(false);
    expect((await update(reporter, { memberIds: ['usr-2', 'usr-6'], adminIds: [] })).ok).toBe(true);
    expect((await update(journalist, { name: 'Removed manager' })).ok).toBe(false);
  });

  it('let a member leave, and the owner delete', async () => {
    let row = server.db.getRow('conversations', 'cnv-1')!;
    expect((await sync(journalist, [{ c: 'conversations', op: 'upsert', id: 'cnv-1', d: { ...row.d, memberIds: row.d.memberIds.filter((id: string) => id !== 'usr-3') }, baseV: row.v }])).body.results[0].ok).toBe(true);
    expect(await visible(journalist, 'conversations')).toEqual([]);
    expect((await send(journalist, 'msg-g-3', { channel: groupChannel('cnv-1'), text: 'بعد المغادرة' })).body.results[0].ok).toBe(false);
    // What she received while a member is still hers.
    expect((await visible(journalist, 'messages')).some((m: any) => m.id === 'msg-g-1')).toBe(true);
    row = server.db.getRow('conversations', 'cnv-1')!;
    expect((await sync(reporter, [{ c: 'conversations', op: 'delete', id: 'cnv-1' }])).body.results[0].ok).toBe(false);
    expect((await sync(editor, [{ c: 'conversations', op: 'upsert', id: 'cnv-1', d: { ...row.d, deletedAt: new Date().toISOString() }, baseV: row.v }])).body.results[0].ok).toBe(true);
    expect((await send(editor, 'msg-g-4', { channel: groupChannel('cnv-1'), text: 'بعد الحذف' })).body.results[0].ok).toBe(false);
  });
});

describe('open channels, references and read markers', () => {
  it('carry station and department channels and a reference to a record', async () => {
    expect((await send(reporter, 'msg-st-1', { channel: stationChannel('gaza'), text: 'تحديث من غزة', ref: { kind: 'news', id: 'nws-1', title: ' خبر القمة ' } })).body.results[0].ok).toBe(true);
    expect(server.db.getRow('messages', 'msg-st-1')!.d).toMatchObject({ ref: { kind: 'news', id: 'nws-1', title: 'خبر القمة' } });
    expect(server.db.getRow('messages', 'msg-st-1')!.d.to).toBeUndefined();
    expect((await send(reporter, 'msg-st-2', { channel: stationChannel('mars'), text: 'x' })).body.results[0].ok).toBe(false);
    expect((await send(reporter, 'msg-q-1', { channel: 'quality', text: 'للمراجعة' })).body.results[0].ok).toBe(true);
    expect((await visible(viewer, 'messages')).some((m: any) => m.id === 'msg-st-1')).toBe(true);
  });

  it('keep each colleague\'s read marker private', async () => {
    const mark = (agent: request.Agent, userId: string, baseV?: number) => sync(agent, [{ c: 'chatReads', op: 'upsert', id: userId, d: { id: userId, userId, seen: { general: new Date().toISOString() } }, ...(baseV ? { baseV } : {}) }]);
    expect((await mark(editor, 'usr-2')).body.results[0].ok).toBe(true);
    expect((await mark(journalist, 'usr-2', server.db.getRow('chatReads', 'usr-2')!.v)).body.results[0].ok).toBe(false);
    expect(await visible(journalist, 'chatReads')).toEqual([]);
    expect((await visible(editor, 'chatReads')).map((r: any) => r.id)).toEqual(['usr-2']);
  });

  it('serve older history to the people of the conversation only', async () => {
    const channel = dmChannel('usr-2', 'usr-3');
    const before = encodeURIComponent(new Date(Date.now() + 60_000).toISOString());
    const mine = await editor.get(`/api/v1/chat/history?channel=${encodeURIComponent(channel)}&before=${before}`);
    expect(mine.body.data.map((m: any) => m.id)).toEqual(['msg-dm-1', 'msg-dm-2', 'msg-dm-3', 'msg-dm-urgent']);
    const theirs = await reporter.get(`/api/v1/chat/history?channel=${encodeURIComponent(channel)}&before=${before}`);
    expect(theirs.body.data).toEqual([]);
    expect((await editor.get('/api/v1/chat/history?channel=SECRET&before=x')).status).toBe(400);
  });
});

describe('files in messages', () => {
  it('are uploaded by any colleague, attached by their uploader and read with the message', async () => {
    const up = await upload(journalist, 'محضر الاجتماع.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'محتوى');
    expect(up.status).toBe(201);
    expect(up.body.data).toMatchObject({ name: 'محضر الاجتماع.docx', size: Buffer.byteLength('محتوى') });
    const id = up.body.data.id;
    expect(server.db.getUpload(id)?.scope).toBe('chat');
    expect((await reporter.get(`/api/v1/media/files/${id}`)).status).toBe(404);
    expect((await upload(journalist, 'x.exe', 'application/x-msdownload', 'MZ')).status).toBe(415);

    // Someone else cannot attach a file they did not upload.
    const channel = dmChannel('usr-2', 'usr-3');
    expect((await send(editor, 'msg-f-x', { channel, text: '', attachments: [{ id }] })).body.results[0]).toMatchObject({ ok: false, code: 'INVALID' });
    const sent = await send(journalist, 'msg-f-1', { channel, text: '', attachments: [{ id, name: 'اسم مزور.pdf', mimeType: 'application/pdf', size: 1 }] });
    expect(sent.body.results[0].ok).toBe(true);
    expect(server.db.getRow('messages', 'msg-f-1')!.d.attachments).toEqual([{ id, name: 'محضر الاجتماع.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: Buffer.byteLength('محتوى') }]);

    const mine = await editor.get(`/api/v1/chat/files/${id}`);
    expect(mine.status).toBe(200);
    expect(mine.headers['content-disposition']).toContain('attachment');
    expect(mine.headers['x-content-type-options']).toBe('nosniff');
    expect(mine.headers['cache-control']).toContain('no-store');
    expect((await editor.get(`/api/v1/media/files/${id}`)).status).toBe(404);
    expect((await reporter.get(`/api/v1/chat/files/${id}`)).status).toBe(404);
    expect((await reporter.get('/api/v1/chat/files/..%2Fsecret')).status).toBe(404);
  });

  it('show pictures in place and survive the clean-up of unused uploads', async () => {
    const up = await upload(reporter, 'صورة.png', 'image/png', pngFixture);
    const id = up.body.data.id;
    await send(reporter, 'msg-f-2', { channel: 'general', text: 'صورة من الميدان', attachments: [{ id }] });
    const file = await viewer.get(`/api/v1/chat/files/${id}`);
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toContain('inline');

    const unused = (await upload(reporter, 'لم ترسل.png', 'image/png', pngFixture)).body.data.id;
    const orphans = server.db.findOrphanUploads(-60_000).map((u) => u.id);
    expect(orphans).toContain(unused);
    expect(orphans).not.toContain(id);
  });
});

describe('conversation search', () => {
  it('matches Arabic names, retains legacy channels, and paginates equal timestamps', async () => {
    const timestamp = '2024-02-08T09:10:00.000Z';
    for (let index = 0; index < 30; index++) {
      const id = 'msg-search-' + String(index).padStart(2, '0');
      server.db.writeRow('messages', id, {
        id, channel: index % 2 ? 'NEWSROOM' : 'newsroom',
        timestamp, text: 'مقابلة عفيفة مع أحمد', userId: 'usr-2',
      }, 0, null);
    }
    const search = editor.get('/api/v1/chat/search');
    const first = await search.query({ channel: 'newsroom', q: 'عفيفه وإحمد' }).expect(200);
    expect(first.body.messages).toHaveLength(25);
    expect(first.body.messages[0]).toMatchObject({ id: 'msg-search-29', text: 'مقابلة عفيفة مع أحمد' });
    const { timestamp: before, id: beforeId } = first.body.next;
    const second = await editor.get('/api/v1/chat/search').query({ channel: 'NEWSROOM', q: 'عفيفه احمد', before, beforeId }).expect(200);
    expect(second.body.messages.map((message: any) => message.id))
      .toEqual(['msg-search-04', 'msg-search-03', 'msg-search-02', 'msg-search-01', 'msg-search-00']);
  });

  it('returns only private history visible at send time and respects media filters', async () => {
    const channel = groupChannel('cnv-search-privacy');
    const timestamp = '2024-02-08T09:10:00.000Z';
    const item = (id: string, to: string[], attachment = false) => server.db.writeRow('messages', id, {
      id, channel, to, timestamp, userId: 'usr-2', text: 'غزة https://example.com/material',
      ...(attachment ? { attachments: [{ id: 'file-1', name: 'التغطية.pdf', mimeType: 'application/pdf', size: 120 }] } : {}),
    }, 0, null);
    item('msg-search-prior', ['usr-2', 'usr-3']);
    item('msg-search-visible', ['usr-2', 'usr-3', 'usr-6'], true);
    const links = await reporter.get('/api/v1/chat/search').query({ channel, kind: 'links', q: 'غزه' }).expect(200);
    expect(links.body.messages.map((message: any) => message.id)).toEqual(['msg-search-visible']);
    const files = await reporter.get('/api/v1/chat/search').query({ channel, kind: 'files', q: 'التغطيه' }).expect(200);
    expect(files.body.messages.map((message: any) => message.id)).toEqual(['msg-search-visible']);
    const hidden = await viewer.get('/api/v1/chat/search').query({ channel, kind: 'links' }).expect(200);
    expect(hidden.body).toEqual({ messages: [] });
    const direct = await reporter.get('/api/v1/chat/search').query({ channel: dmChannel('usr-2', 'usr-3'), q: 'الشهادة' }).expect(200);
    expect(direct.body).toEqual({ messages: [] });
  });
});

it('loads only saved messages the authenticated colleague may read', async () => {
  const workSections = { order: ['my-tasks'], hidden: [] };
  const save = (agent: request.Agent, userId: string, saved: string[]) => sync(agent, [{
    c: 'workspacePrefs', id: userId, op: 'upsert', d: { workSections, chatInbox: { pinned: [], archived: [], saved } },
  }]);
  expect((await save(editor, 'usr-2', ['msg-dm-1', 'msg-search-prior'])).body.results[0].ok).toBe(true);
  const mine = await editor.get('/api/v1/chat/saved').query({ q: 'الشهاده' }).expect(200);
  expect(mine.body.messages.map((message: any) => message.id)).toEqual(['msg-dm-1']);
  expect((await save(reporter, 'usr-6', ['msg-dm-1', 'msg-search-prior', 'msg-search-visible'])).body.results[0].ok).toBe(true);
  const theirs = await reporter.get('/api/v1/chat/saved').expect(200);
  expect(theirs.body.messages.map((message: any) => message.id)).toEqual(['msg-search-visible']);
});

it('calculates presence from authenticated activity, keeps last seen after logout, and honors privacy', async () => {
  const peer = await loginAgent(server.app, 'producer@akhbar.tv');
  const myself = (await peer.get('/api/v1/auth/me')).body.user.id as string;
  const get = () => editor.get('/api/v1/chat/presence').query({ users: myself });
  await peer.post('/api/v1/chat/presence/heartbeat').set(H).send({ userId: 'usr-2' }).expect(204);
  const visible = (await get().expect(200)).body[myself];
  expect(visible).toEqual({ online: true, lastSeenAt: expect.any(String) });
  expect(server.db.chatPresence([myself], Date.parse(visible.lastSeenAt) + 180_000)[myself])
    .toEqual({ online: false, lastSeenAt: visible.lastSeenAt });
  const workSections = { order: ['my-tasks'], hidden: [] };
  const save = (sharePresence: boolean, baseV?: number) => sync(peer, [{
    c: 'workspacePrefs', op: 'upsert', id: myself, baseV, d: { workSections, chatInbox: { pinned: [], archived: [], sharePresence } },
  }]);
  expect((await save(false)).body.results[0].ok).toBe(true);
  expect((await get().expect(200)).body[myself]).toBeUndefined();
  expect((await save(true, server.db.getRow('workspacePrefs', myself)!.v)).body.results[0].ok).toBe(true);
  await peer.post('/api/v1/auth/logout').set(H).send({}).expect(200);
  expect((await get().expect(200)).body[myself]).toEqual({ online: false, lastSeenAt: visible.lastSeenAt });
  expect((await editor.get('/api/v1/chat/presence').query({ users: '**' })).status).toBe(400);
});
