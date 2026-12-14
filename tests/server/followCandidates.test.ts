import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { buildAuthContext, type AuthContext } from '../../src/server/auth';
import { followCandidates, followSource, followSources } from '../../src/server/followCandidates';
import { dmChannel, groupChannel, messageEntryPath } from '../../src/shared/chat';
import type { CollectionName } from '../../src/shared/collections';
import type { FollowInput } from '../../src/shared/followRules';

let server: Awaited<ReturnType<typeof createTestServer>>;
let admin: AuthContext;
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
const write = (c: CollectionName, id: string, data: object) =>
  server.db.writeRow(c, id, { id, ...data }, server.db.positionBounds(c).min - 1, null);
const actor = (id: string) => buildAuthContext(server.db, server.db.getRow('users', id)!.d, 'follow-tests');
const rule = (patch: Partial<FollowInput>): FollowInput => ({
  name: 'متابعة', trigger: 'keyword', scope: 'personal', condition: 'الانتخابات', sourceId: 'wires',
  recipientId: 'usr-1', action: 'notify', stationId: '', ...patch,
});
const candidates = (patch: Partial<FollowInput>, auth = admin) => followCandidates(server.db, auth, rule(patch));

beforeAll(async () => {
  server = await createTestServer();
  admin = actor('usr-1');
});
afterAll(() => server.close());

describe('follow rule inputs', () => {
  it('checks the actual discussion and membership before storing a structured reply', async () => {
    const sender = await loginAgent(server.app, 'editor@akhbar.tv');
    const send = async (id: string, channel: string, replyToMessageId: unknown) => {
      const response = await sender.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
        ops: [{ c: 'messages', op: 'upsert', id, d: { id, text: 'تم', channel, replyToMessageId } }],
      }).expect(200);
      return response.body.results[0].ok;
    };
    const channel = dmChannel('usr-1', 'usr-2');
    const question = { channel, timestamp: ago(300), userId: 'usr-1', text: 'هل وصلت الوثائق؟' };
    write('messages', 'question', question);
    const monitor = { trigger: 'reply' as const, sourceId: 'question', minutes: 1, replyUserId: 'usr-2' };
    const personal = followSources(server.db, admin, 'personal');
    expect(personal.reply).toContainEqual(expect.objectContaining({ id: 'question', userIds: ['usr-2'] }));
    expect(personal.message.some(choice => choice.id === channel)).toBe(true);
    expect(followSources(server.db, actor('usr-3'), 'personal').reply.some(choice => choice.id === 'question')).toBe(false);
    expect(followSources(server.db, admin, 'team').message.some(choice => choice.id === channel)).toBe(false);
    expect(candidates({ ...monitor, scope: 'system', condition: 'missing' })).toEqual([]);
    expect(candidates({ ...monitor, replyUserId: 'usr-3', condition: 'missing' })).toEqual([]);
    expect(candidates({ ...monitor, condition: 'missing', minutes: 20 })).toEqual([]);
    write('messages', 'fake-answer', { ...question, userId: 'usr-2', timestamp: ago(180), text: '> هل وصلت الوثائق؟\nنعم' });
    expect(candidates({ ...monitor, condition: 'missing' })).toMatchObject([{ at: Date.parse(question.timestamp) + 60_000 }]);
    expect(candidates({ ...monitor, condition: 'received' })).toEqual([]);
    expect(await send('bad-channel', 'general', 'question')).toBe(false);
    expect(await send('bad-id', channel, {})).toBe(false);
    write('messages', 'withdrawn', { ...question, removedAt: ago(10) });
    expect(await send('bad-removed', channel, 'withdrawn')).toBe(false);
    expect(await send('answer', channel, 'question')).toBe(true);
    expect(server.db.getRow('messages', 'answer')?.d.replyToMessageId).toBe('question');
    expect(candidates({ ...monitor, condition: 'received' })).toMatchObject([{ title: 'تم', link: messageEntryPath(channel, 'answer') }]);
    expect(candidates({ ...monitor, condition: 'missing' })).toEqual([]);
    const group = groupChannel('follow-team');
    write('conversations', 'follow-team', { name: 'المناوبة', memberIds: ['usr-1', 'usr-2', 'usr-3'] });
    write('messages', 'history', { ...question, channel: group, to: ['usr-1', 'usr-3'] });
    expect(await send('not-in-original-group', group, 'history')).toBe(false);
    expect(candidates({ ...monitor, condition: 'missing', sourceId: 'history' })).toEqual([]);
  });

  it('matches public chat keywords and suppresses absence when a channel scan is incomplete', () => {
    const post = { channel: 'general', text: 'تغطية الإنتِخابات', timestamp: ago(600), userId: 'usr-1' };
    write('messages', 'public-question', post);
    expect(candidates({ trigger: 'message', sourceId: 'general', scope: 'team' }))
      .toContainEqual(expect.objectContaining({ link: messageEntryPath('general', 'public-question') }));
    server.db.transaction(() => {
      for (let i = 0; i < 250; i++) write('messages', 'busy-' + i, { ...post, text: 'تحديث', timestamp: ago(120) });
    });
    const monitor = rule({ trigger: 'reply', sourceId: 'public-question', replyUserId: 'usr-2', condition: 'missing', minutes: 1 });
    expect(followSource(server.db, admin, monitor)).toMatchObject({ id: 'public-question', userIds: ['usr-2'] });
    expect(candidates(monitor)).toEqual([]);
  });

  it('uses workflow timestamps, normalized news text and current module access', () => {
    const timestamp = ago(900);
    const news = { title: 'خبر محلي', summary: '<p>الإنتِخابات</p>', status: 'APPROVED', updatedAt: ago(30),
      workflowLogs: [{ fromStatus: 'PENDING', toStatus: 'APPROVED', timestamp }] };
    write('news', 'follow-news', news);
    write('news', 'follow-deleted-news', { ...news, deletedAt: ago(9) });
    expect(candidates({ trigger: 'news', sourceId: 'follow-news', condition: 'APPROVED' }))
      .toMatchObject([{ at: Date.parse(timestamp), link: '/news/follow-news' }]);
    expect(candidates({ trigger: 'news', sourceId: 'follow-news', condition: 'PUBLISHED' })).toEqual([]);
    const links = candidates({ sourceId: 'news' }).map(item => item.link);
    expect(links).toContain('/news/follow-news');
    expect(links).not.toContain('/news/follow-deleted-news');
    const denied = { ...admin, moduleAllowed: () => false };
    expect(followSources(server.db, denied, 'personal').keyword).toEqual([]);
    expect(candidates({ sourceId: 'news' }, denied)).toEqual([]);
  });

  it('reads only settled, accessible media in the designated folder', () => {
    write('mediaFolders', 'follow-folder', { name: 'مواد الميدان', ownerId: 'usr-1' });
    const media = { folderId: 'follow-folder', title: 'تغطية محلية', mediaType: 'VIDEO', createdAt: ago(90), ownerId: 'usr-1' };
    write('media', 'settled', media);
    write('media', 'uploading', { ...media, createdAt: ago(1) });
    write('media', 'other-folder', { ...media, folderId: 'elsewhere' });
    write('media', 'photo', { ...media, mediaType: 'IMAGE' });
    write('media', 'private', { ...media, privateMessageMedia: { messageId: 'm', uploadId: 'u' } });
    const input = { trigger: 'folder' as const, sourceId: 'follow-folder', condition: 'video' };
    expect(candidates(input)).toMatchObject([{ link: '/media/settled' }]);
    expect(candidates({ ...input, condition: 'any' })).toHaveLength(2);
    expect(candidates(input, { ...admin, can: () => false })).toEqual([]);
  });

  it('binds social observations to one channel even when names collide across platforms', () => {
    const channels = [
      ['x', 'https://x.com/one_desk'], ['telegram', 'https://t.me/one_desk'],
      ['youtube', 'https://www.youtube.com/feeds/videos.xml?channel_id=UCABCDEFGHIJ123456789012'],
      ['whatsapp', 'https://whatsapp.com/channel/one_desk1'],
    ] as const;
    const manual = { title: 'تغطية الانتخابات', fetchedAt: ago(12), sourceId: 'manual',
      sourceName: 'مرصد مشترك', manual: true, medium: 'SOCIAL' };
    for (const [trigger, feedUrl] of channels) {
      const observedSourceId = 'desk-' + trigger;
      write('sources', observedSourceId, { name: manual.sourceName, feedUrl, monitorTransport: trigger === 'youtube' ? 'feed' : trigger });
      write('wires', 'from-' + trigger, { ...manual, observedSourceId });
    }
    write('wires', 'ambiguous', manual);
    write('wires', 'unlinked', { ...manual, observedSourceId: null });
    write('wires', 'unknown', { ...manual, observedSourceId: 'missing' });
    write('wires', 'wrong-medium', { ...manual, observedSourceId: 'desk-x', medium: 'TV' });
    for (const [trigger] of channels) {
      expect(candidates({ trigger, sourceId: 'desk-' + trigger })).toMatchObject([{ link: '/wires/from-' + trigger }]);
    }
  });

  it('resolves channel IDs and matches legacy WhatsApp observations only for unique names', () => {
    const channels = [
      ['x', 'https://x.com/newsdesk'], ['telegram', 'https://t.me/newsdesk'],
      ['youtube', 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012'],
      ['whatsapp', 'https://whatsapp.com/channel/123456789'],
    ] as const;
    const wire = { title: 'تغطية الانتخابات', fetchedAt: ago(10) };
    for (const [trigger, feedUrl] of channels) {
      const sourceId = 'src-' + trigger;
      write('sources', sourceId, { name: 'منصة ' + trigger, feedUrl, feedEnabled: trigger !== 'whatsapp', monitorTransport: trigger === 'youtube' ? 'feed' : trigger });
      write('wires', 'item-' + trigger, { ...wire, sourceId });
    }
    const manual = { ...wire, sourceId: 'manual', sourceName: 'منصة whatsapp', manual: true, medium: 'SOCIAL' };
    write('wires', 'manual-match', manual);
    write('wires', 'manual-unlinked', { ...manual, observedSourceId: null });
    write('wires', 'manual-elsewhere', { ...manual, observedSourceId: 'src-x', medium: 'WEB' });
    write('wires', 'manual-wrong-name', { ...manual, sourceName: 'قناة مختلفة' });
    write('wires', 'manual-tv', { ...manual, medium: 'TV' });
    const sources = followSources(server.db, admin, 'personal');
    for (const [trigger] of channels) {
      const sourceId = 'src-' + trigger;
      expect(sources[trigger]).toContainEqual(expect.objectContaining({ id: sourceId }));
      expect(candidates({ trigger, sourceId })).toMatchObject([{ link: trigger === 'whatsapp' ? '/wires/manual-match' : '/wires/item-' + trigger }]);
      expect(candidates({ trigger, sourceId }, { ...admin, can: () => false })).toEqual([]);
    }
    expect(candidates({ trigger: 'telegram', sourceId: 'src-x' })).toEqual([]);
    expect(candidates({ sourceId: 'wires' })).toContainEqual(expect.objectContaining({ link: '/wires/item-x' }));
  });
});
