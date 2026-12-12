import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { resolvePublishedStudioEvidence, searchStudioEvidence } from '../../src/server/studioEvidenceRouter';
import { parseFeed, ingestFeed } from '../../src/server/wires';
import { buildAuthContext } from '../../src/server/auth';

let server: Awaited<ReturnType<typeof createTestServer>>;
let local: ReturnType<typeof buildAuthContext>;
let otherStation: ReturnType<typeof buildAuthContext>;

beforeAll(async () => {
  server = await createTestServer({ OPENAI_API_KEY: 'fixture-openai-key' });
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', { ...settings.d, stations: [
    { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
  ] }, settings.p, null);
  for (const [id, stationId] of [['usr-2', 'gaza'], ['usr-3', 'beirut']]) {
    const user = db.getRow('users', id)!;
    db.writeRow('users', id, { ...user.d, stationId }, user.p, null);
  }
  db.writeRow('stories', 'studio-search-story', { id: 'studio-search-story', title: 'تغطية غزة', stationId: 'gaza' }, 0, null);
  db.writeRow('stories', 'studio-hidden-story', { id: 'studio-hidden-story', title: 'تغطية غزة عنوان محجوب', stationId: 'beirut' }, 0, null);
  db.writeRow('wires', 'studio-search-wire', { id: 'studio-search-wire', title: 'تصريح عن معبر غزة', summary: 'تفاصيل محفوظة من المصدر', sourceName: 'وكالة تجريبية', stationId: 'gaza' }, 0, null);
  db.writeRow('wires', 'studio-hidden-wire', { id: 'studio-hidden-wire', title: 'تصريح غزة محجوب', sourceName: 'مصدر آخر', stationId: 'beirut' }, 0, null);
  db.writeRow('news', 'studio-search-news', { id: 'studio-search-news', title: 'خبر معبر غزة', summary: 'تطور محفوظ من المادة', wireId: 'studio-search-wire', storyId: 'studio-search-story', stationId: 'gaza', eventDate: '2026-12-10', status: 'APPROVED' }, 0, null);
  db.writeRow('news', 'studio-hidden-news', { id: 'studio-hidden-news', title: 'خبر غزة سري', stationId: 'beirut' }, 0, null);
  db.writeRow('news', 'studio-private-news', { id: 'studio-private-news', title: 'خبر غزة حساس', stationId: 'gaza', status: 'APPROVED', isSensitive: true }, 0, null);
  for (const [id, stationId, extra] of [
    ['studio-published', 'gaza', {}],
    ['studio-published-other', 'beirut', {}],
    ['studio-published-private', 'gaza', { isSensitive: true }],
    ['studio-published-embargo', 'gaza', { embargoUntil: '2099-01-01T00:00:00Z' }],
  ] as const) {
    db.writeRow('news', id, { id, title: 'خبر منشور عن غزة', summary: '<p>مقتطف منشور للاختبار</p>', status: 'PUBLISHED',
      stationId, internalNotes: 'ملاحظات تحريرية داخلية', ...extra }, 0, null);
  }
  local = buildAuthContext(db, db.getRow('users', 'usr-2')!.d, 'fixture-session');
  otherStation = buildAuthContext(db, db.getRow('users', 'usr-3')!.d, 'fixture-session');
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => server.close());

it('returns authorized local material with separate event date and source attribution', async () => {
  const response = searchStudioEvidence(server.db, local, 'newsroom', 'studio-search-story', 'غزة');
  expect(response.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'studio-search-news', kind: 'news', eventDate: '2026-12-10', source: 'وكالة تجريبية', relatedArticleId: 'studio-search-news' }),
    expect.objectContaining({ id: 'studio-search-wire', kind: 'wire', source: 'وكالة تجريبية' }),
    expect.objectContaining({ id: 'studio-search-story', kind: 'story' }),
  ]));
  expect(JSON.stringify(response)).not.toMatch(/محجوب|سري/);
});

it('previews an attributed feed match deep in the body without authorizing it as published copy', () => {
  const feed = parseFeed(`<rss xmlns:content="urn:content"><channel><item><title>${'عنوان'.repeat(50)}</title>
    <description>وصف قصير</description><content:encoded><![CDATA[<p>${'فقرة '.repeat(560)}مطابقة متأخرة</p>]]></content:encoded>
    </item></channel></rss>`);
  ingestFeed(server.db, { id: 'fixture-rss', name: 'مصدر محلي' }, feed, { allowPrivateHosts: false, pollMinutes: 1, retentionDays: 2 });
  const result = searchStudioEvidence(server.db, local, 'newsroom', undefined, 'مطابقة متأخرة');
  const wire = result.items.find(item => item.kind === 'wire')!;
  expect(wire).toMatchObject({ source: 'مصدر محلي', canAttach: false });
  expect(wire.excerpt).toContain('مطابقة متأخرة');
  expect(wire.excerpt.length).toBeLessThanOrEqual(221);
  expect(wire.publishedExcerpt).toBeUndefined();
  expect(resolvePublishedStudioEvidence(server.db, local, [{ kind: 'news', id: wire.id, version: wire.version }])).toBeNull();
});

it('keeps workspace context access and station ACL in force', async () => {
  expect(() => searchStudioEvidence(server.db, local, 'newsroom', 'studio-hidden-story', 'غزة')).toThrow('التغطية غير متاحة.');
  const response = searchStudioEvidence(server.db, otherStation, 'newsroom', undefined, 'غزة');
  expect(response.items.map(item => item.id)).not.toContain('studio-search-news');
  expect(response.items.map(item => item.id)).not.toContain('studio-search-wire');
  expect(response.items.map(item => item.id)).not.toContain('studio-search-story');
});

it('previews the exact published excerpt that can be attached, with recent ACL and revision checks', () => {
  const row = server.db.getRow('news', 'studio-published')!;
  const ref = { kind: 'news' as const, id: row.id, version: row.v };
  const result = searchStudioEvidence(server.db, local, 'newsroom', undefined, 'غزة');
  const excerpt = { title: 'خبر منشور عن غزة', text: 'مقتطف منشور للاختبار' };
  expect(result.items.find(item => item.id === row.id)?.publishedExcerpt).toEqual(excerpt);
  expect(result.items.find(item => item.id === 'studio-search-news')?.publishedExcerpt).toBeUndefined();
  expect(result.items.find(item => item.id === 'studio-published-private')?.publishedExcerpt).toBeUndefined();
  expect(resolvePublishedStudioEvidence(server.db, local, [ref])).toEqual([{ id: row.id, version: row.v, ...excerpt }]);
  expect(resolvePublishedStudioEvidence(server.db, local, [{ ...ref, version: row.v + 1 }])).toBeNull();
  expect(resolvePublishedStudioEvidence(server.db, otherStation, [ref])).toBeNull();
});

it('requires confirmation and sends only the selected published title and excerpt to a mocked provider', async () => {
  const agent = await loginAgent(server.app, 'editor@akhbar.tv');
  const headers = { 'X-NRCS-Client': 'web' };
  const reference = (id: string) => ({ kind: 'news', id, version: server.db.getRow('news', id)!.v });
  const ref = reference('studio-published');
  const fetch = vi.fn(async (_url: unknown, _options?: RequestInit) => Response.json({ status: 'completed', output: [
    { type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', annotations: [], text: '{"suggestions":[]}' }] },
  ] }));
  vi.stubGlobal('fetch', fetch);
  const request = (publishedEvidence: unknown) => agent.post('/api/v1/ai/copilot').set(headers)
    .send({ workspace: 'newsroom', mode: 'IDEAS', content: 'أفكار للاختبار', publishedEvidence });
  expect((await request({ confirmed: false, references: [ref] })).body.code).toBe('AI_PUBLISHED_EVIDENCE_INVALID');
  expect((await request({ confirmed: true, references: [{ ...ref, kind: 'wire' }] })).body.code).toBe('AI_PUBLISHED_EVIDENCE_INVALID');
  expect((await request({ confirmed: true, references: [{ ...ref, text: 'نص من العميل' }] })).body.code).toBe('AI_PUBLISHED_EVIDENCE_INVALID');
  expect((await request({ confirmed: true, references: [{ ...ref, version: ref.version + 1 }] })).body.code).toBe('AI_PUBLISHED_EVIDENCE_CHANGED');
  for (const invalid of ['studio-search-news', 'studio-published-other', 'studio-published-private', 'studio-published-embargo']) {
    expect((await request({ confirmed: true, references: [ref, reference(invalid)] })).body.code).toBe('AI_PUBLISHED_EVIDENCE_CHANGED');
  }
  expect(fetch).not.toHaveBeenCalled();
  expect((await request(undefined)).status).toBe(200);
  expect(String(fetch.mock.calls[0][1]?.body)).not.toContain('مقتطف منشور للاختبار');
  expect((await request({ confirmed: true, references: [ref] })).status).toBe(200);
  expect(fetch).toHaveBeenCalledTimes(2);
  const output = String(fetch.mock.calls[1][1]?.body);
  expect(output).toContain('مقتطف منشور للاختبار');
  expect(output).toContain('خبر منشور عن غزة');
  expect(output).not.toContain(ref.id);
  expect(output).not.toContain('ملاحظات تحريرية داخلية');
});
