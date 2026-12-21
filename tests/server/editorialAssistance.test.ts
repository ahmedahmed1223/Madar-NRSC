import { expect, it } from 'vitest';
import { assistanceFor, citedExtracts, validAssistance, wireSuggestion } from '../../src/shared/editorialAssistance';
import { createTestServer, loginAgent } from '../helpers';
import { hydrateAgentToolContext } from '../../src/server/aiWorkspace/agentTools';
import { buildAuthContext } from '../../src/server/auth';

it('uses a distinct evidence minimum for each station and keeps wire triage advisory', () => {
  const policies = { a: { wireSuggestions: false, minimumSources: 4 } };
  expect(assistanceFor(policies, 'b')).toEqual({ wireSuggestions: true, minimumSources: 2 });
  expect(assistanceFor(policies, 'a')).toEqual(policies.a);
  expect(validAssistance(policies, [{ id: 'b' }])).toBe(false);
  expect(validAssistance(policies, [{ id: 'a' }])).toBe(true);
  expect(validAssistance({ a: { wireSuggestions: true, minimumSources: 1 } }, [{ id: 'a' }])).toBe(false);
  expect(wireSuggestion(true, ['اقتصاد'], [])).toBe('أولوية عاجلة');
  expect(wireSuggestion(false, ['اقتصاد'], ['معبر'])).toBe('تغطية معبر');
  expect(wireSuggestion(false, [], [])).toBe('أولوية عادية');
});

it('limits archive quotes to accessible published evidence and rejects copied or incomplete claims', async () => {
  const server = await createTestServer();
  try {
    const { db } = server;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', 'singleton', { ...settings.d, stations: [
      { id: 'a', name: 'الأولى', linkedIds: [] }, { id: 'b', name: 'الثانية', linkedIds: [] },
    ] }, settings.p, null);
    const user = db.getRow('users', 'usr-2')!;
    db.writeRow('users', user.id, { ...user.d, stationId: 'a' }, user.p, null);
    const add = (id: string, summary: string, extra = {}) => db.writeRow('news', id,
      { id, title: 'موجز', stationId: 'a', status: 'PUBLISHED', summary, ...extra }, 0, null);
    const line = 'افتتاح معبر تجريبي اليوم.';
    add('item1', line);
    add('item2', line);
    add('item3', 'معبر خاص', { isPrivate: true });
    add('item4', 'معبر خارج النطاق', { stationId: 'b' });
    add('item5', 'معبر قيد المراجعة', { status: 'UNDER_REVIEW' });
    add('item6', 'معبر محظور', { embargoUntil: '2099-01-01T00:00:00Z' });
    const agent = await loginAgent(server.app, 'editor@akhbar.tv');
    const search = () => agent.get('/api/v1/studio/evidence').query({ workspace: 'newsroom', q: 'معبر', digest: 1 }).expect(200);
    expect((await search()).body.data.digest).toEqual({ minimum: 2, quotes: [] });
    add('item7', 'تفاصيل تمهيدية. إعادة فتح معبر ثانٍ.');
    const { data } = (await search()).body;
    expect(data.digest.quotes.map((item: { number: number }) => item.number)).toEqual([1, 2]);
    expect(new Set(data.digest.quotes.map((item: { quote: string }) => item.quote))).toEqual(new Set([line, 'إعادة فتح معبر ثانٍ.']));
    expect(citedExtracts(data.items, 'معبر', 3)).toEqual([]);
    const actor = buildAuthContext(db, db.getRow('users', user.id)!.d, 'test-session');
    const tools = hydrateAgentToolContext(db, actor, { useTools: true, query: 'معبر' });
    expect(JSON.stringify(tools)).not.toMatch(/محظور|خارج النطاق|خاص|قيد المراجعة/);
    const live = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', 'singleton', { ...live.d, editorialAssistance: { a: { minimumSources: 3, wireSuggestions: true } } }, live.p, null);
    expect((await search()).body.data.digest).toEqual({ minimum: 3, quotes: [] });
  } finally { await server.close(); }
});
