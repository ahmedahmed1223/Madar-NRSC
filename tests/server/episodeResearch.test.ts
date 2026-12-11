import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let local: Awaited<ReturnType<typeof loginAgent>>;
let remote: Awaited<ReturnType<typeof loginAgent>>;

const path = (episodeId: string) => '/api/v1/episodes/' + episodeId + '/research';
const ep = 'ais14-topic-episode';
const primary = 'ais14-linked-story';
const topicOnly = 'ais14-topic-story';
const unscoped = 'ais14-unrelated';
const wire = 'wire-ais14-cited';
const outsideWire = 'wire-ais14-restricted';
const outsideNews = 'ais14-restricted-story';
const delegated = 'ais14-owner-station-only';
const program = 'ais14-local-program';
const texts = { title: 'أثر قرارات المجلس على المواصلات', idea: 'بحث النقل وأثره على الأحياء', angle: 'ما الآثار على المواصلات المحلية؟' };

beforeAll(async () => {
  server = await createTestServer();
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', { ...settings.d, stations: [
    { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
  ] }, settings.p, null);
  for (const [userId, stationId] of [['usr-4', 'gaza'], ['usr-5', 'beirut']]) {
    const row = db.getRow('users', userId)!;
    db.writeRow('users', userId, { ...row.d, stationId, departmentId: 'production',
      customPermissions: ['episodes.view', 'programs.view', 'news.view', 'media.view'] }, row.p, null);
  }
  const producer = db.getRow('users', 'usr-4')!;
  const role = db.listCollection('roles').find(row => row.d.roleCode === producer.d.role)!;
  db.writeRow('roles', role.id, { ...role.d, screens: ['episodes', 'news', 'wires'] }, role.p, null);
  db.writeRow('programs', program, { id: program, name: 'لقاء البلدية', stationId: 'gaza' }, 0, null);
  const episode = { id: ep, title: texts.title, programId: program, brief: { idea: texts.idea, angle: texts.angle },
    linkedNewsIds: [primary, outsideNews, delegated, 'ais14-news-deleted'],
    topics: [
      { id: 'ais14-topic-with-news', title: 'تأثير النقل', newsIds: [primary, topicOnly, outsideNews] },
      { id: 'ais14-topic-empty', title: 'ما مصادر المتابعة؟', newsIds: [outsideNews] },
    ],
  };
  // One older episode gets its station from its programme.
  db.writeRow('episodes', ep, { ...episode, broadcastDate: '2026-11-25' }, 0, null);
  db.writeRow('episodes', 'research-prior-local', { id: 'research-prior-local', title: 'المواصلات في اللقاء السابق',
    programId: program, stationId: 'gaza', broadcastDate: '2026-11-20', brief: { idea: 'نص من الحلقة السابقة' } }, 0, null);
  db.writeRow('episodes', 'research-prior-outside', { id: 'research-prior-outside', title: 'حلقة من محطة أخرى',
    programId: program, stationId: 'beirut', broadcastDate: '2026-11-21' }, 0, null);
  db.writeRow('episodes', 'research-later-local', { id: 'research-later-local', title: 'حلقة مستقبلية',
    programId: program, stationId: 'gaza', broadcastDate: '2026-11-28' }, 0, null);
  db.writeRow('episodes', 'ais14-conflicting-stations', { ...episode, id: 'ais14-conflicting-stations', stationId: 'beirut' }, 0, null);
  const archived = [{ id: 'ais14-secret-attachment', materialId: 'ais14-secret-material', startMs: 1200, endMs: 4800 }];
  db.setMeta('media_archive:v1:episodes:' + ep, JSON.stringify(archived));
  db.writeRow('wires', wire, { id: wire, stationId: 'gaza', title: 'بيان البلدية', sourceName: 'مرصد البلدية',
    summary: 'نص المصدر الذي لا يُنسخ إلى ملف البحث', publishedAt: '2026-11-18T08:00:00+02:00', fetchedAt: '2026-11-18T08:15:00+02:00' }, 0, null);
  db.writeRow('wires', outsideWire, { id: outsideWire, stationId: 'beirut', title: 'عنوان مادة محجوبة', sourceName: 'اسم مصدر محجوب' }, 0, null);
  db.writeRow('sources', 'ais14-catalog', { id: 'ais14-catalog', stationId: 'gaza', name: 'دليل المصادر المحلية' }, 0, null);
  const writeNews = (id: string, payload: object) => db.writeRow('news', id, { id, stationId: 'gaza', status: 'PUBLISHED', ...payload }, 0, null);
  writeNews(primary, { title: 'رصد اجتماع المجلس', eventDate: '2026-11-17', publishDate: '2026-11-19T11:20:00Z',
    wireId: wire, content: 'جسم الخبر غير المطلوب', internalNotes: 'ملاحظات غير معروضة' });
  writeNews(topicOnly, { title: 'متابعة مسارات المواصلات', eventDate: '2026-02-30', scheduledDate: '2026-11-20T10:00:00Z',
    wireId: outsideWire, sourceId: 'ais14-catalog' });
  writeNews(outsideNews, { title: 'عنوان خبر من محطة أخرى', stationId: 'beirut', eventDate: '2026-11-20' });
  writeNews(delegated, { title: 'عنوان محطة مالك الخبر المحجوبة', stationId: null, ownerStationId: 'beirut' });
  writeNews('ais14-news-deleted', { title: 'عنوان خبر محذوف', deletedAt: '2026-11-20T10:00:00Z' });
  writeNews(unscoped, { title: 'خبر غير مرتبط بالحلقة' });
  local = await loginAgent(server.app, 'producer@akhbar.tv');
  remote = await loginAgent(server.app, 'presenter@akhbar.tv');
});
afterAll(() => server.close());

it('uses stored linked news and dates only, suppresses protected details, and makes no writes or external requests', async () => {
  const rev = server.db.currentRev();
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    const result = await local.get(path(ep)).expect(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body.data).toMatchObject({
      scope: { userId: 'usr-4', dbId: server.db.dbId },
      episode: { id: ep, title: texts.title, path: '/episodes/' + ep, version: 1, brief: { idea: texts.idea, angle: texts.angle } },
      archive: 'separate-rights-check', newsAccess: true,
      previousEpisodes: [{
        id: 'research-prior-local', title: 'المواصلات في اللقاء السابق', path: '/episodes/research-prior-local',
        broadcastDate: { value: '2026-11-20', precision: 'day' },
      }],
      topics: [{ id: 'ais14-topic-with-news', articleIds: [primary, topicOnly] }, { id: 'ais14-topic-empty', articleIds: [] }],
      articles: [
        { id: primary, title: 'رصد اجتماع المجلس', path: '/news/' + primary, eventDate: { value: '2026-11-17', precision: 'day' },
          publicationDate: { value: '2026-11-19T11:20:00.000Z', precision: 'instant' }, source: { kind: 'wire', id: wire,
            title: 'بيان البلدية', name: 'مرصد البلدية', path: '/wires/' + wire, dateKind: 'published',
            date: { value: '2026-11-18T06:00:00.000Z', precision: 'instant' }, retrievedAt: { value: '2026-11-18T06:15:00.000Z', precision: 'instant' },
          } },
        { id: topicOnly, source: { kind: 'catalog', name: 'دليل المصادر المحلية' } },
      ],
      gaps: expect.arrayContaining([
        { kind: 'missing-event-date', articleIds: [topicOnly] },
        { kind: 'missing-publication-date', articleIds: [topicOnly] },
        { kind: 'missing-source-record', articleIds: [topicOnly] },
        { kind: 'topic-without-visible-news', topicIds: ['ais14-topic-empty'] },
      ]),
    });
    expect(result.body.data.articles[1]).not.toHaveProperty('publicationDate');
    expect(JSON.stringify(result.body)).not.toMatch(/ais14-secret|ais14-restricted|ais14-owner-station-only|ais14-unrelated|ais14-news-deleted|مادة محجوبة|جسم الخبر|ملاحظات غير معروضة|نص المصدر|research-prior-outside|research-later-local|نص من الحلقة السابقة/);
    await local.get(path(ep) + '?articleIds=' + unscoped).expect(400);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
  expect(server.db.currentRev()).toBe(rev);
});

it('rechecks programme scope, screen access, and changing newsroom and wire permissions', async () => {
  const { db } = server;
  await remote.get(path(ep)).expect(404);
  await local.get(path('ais14-conflicting-stations')).expect(404);
  const user = db.getRow('users', 'usr-4')!;
  const role = db.listCollection('roles').find(row => row.d.roleCode === user.d.role)!;
  const settings = db.getRow('settings', 'singleton')!;
  try {
    db.writeRow('settings', 'singleton', { ...settings.d, moduleAccess: {
      ...settings.d.moduleAccess, programmeAi: { mode: 'everyone', scopes: [{ stationId: 'gaza', mode: 'disabled' }] },
    } }, settings.p, null);
    await local.get(path(ep)).expect(404);
    db.writeRow('settings', 'singleton', settings.d, settings.p, null);

    db.writeRow('roles', role.id, { ...role.d, screens: ['programs', 'news', 'wires'] }, role.p, null);
    await local.get(path(ep)).expect(404);
    db.writeRow('roles', role.id, { ...role.d, screens: ['episodes', 'news'] }, role.p, null);
    const newsWithoutWires = (await local.get(path(ep)).expect(200)).body.data;
    expect(newsWithoutWires.articles[0]).not.toHaveProperty('source');
    expect(JSON.stringify(newsWithoutWires)).not.toContain(wire);

    db.writeRow('roles', role.id, { ...role.d, screens: ['episodes'] }, role.p, null);
    const restricted = (await local.get(path(ep)).expect(200)).body.data;
    expect(restricted).toMatchObject({ newsAccess: false, articles: [], gaps: [{ kind: 'no-visible-news' }] });
    expect(JSON.stringify(restricted)).not.toContain(primary);
  } finally {
    db.writeRow('roles', role.id, role.d, role.p, null);
    db.writeRow('settings', 'singleton', settings.d, settings.p, null);
  }
  const sourceRow = db.getRow('wires', wire)!;
  try {
    db.writeRow('wires', wire, { ...sourceRow.d, stationId: 'beirut' }, sourceRow.p, null);
    expect((await local.get(path(ep)).expect(200)).body.data.articles[0]).not.toHaveProperty('source');
  } finally {
    db.writeRow('wires', wire, sourceRow.d, sourceRow.p, null);
  }
});

it('checks the current station after reading older episode references and can still show local evidence on read failure', async () => {
  const { db } = server;
  const previous = db.previousProgrammeEpisodeIds.bind(db);
  const user = db.getRow('users', 'usr-4')!;
  const read = vi.spyOn(db, 'previousProgrammeEpisodeIds');
  try {
    read.mockImplementationOnce(async (...args) => {
      const rows = await previous(...args);
      db.writeRow('users', user.id, { ...user.d, stationId: 'beirut' }, user.p, null);
      return rows;
    });
    const denied = await local.get(path(ep)).expect(404);
    expect(denied.text).not.toMatch(/research-prior-local|المواصلات في اللقاء السابق/);
    db.writeRow('users', user.id, user.d, user.p, null);

    read.mockRejectedValueOnce(new Error('Synthetic history read failure'));
    const available = await local.get(path(ep)).expect(200);
    expect(available.body.data).toMatchObject({
      episodeHistoryUnavailable: true, previousEpisodes: [], articles: expect.arrayContaining([expect.objectContaining({ id: primary })]),
    });
    expect(available.text).not.toContain('Synthetic history read failure');
  } finally {
    read.mockRestore();
    db.writeRow('users', user.id, user.d, user.p, null);
  }
});

it('marks an RSS timestamp equal to retrieval as retrieval and applies the bounded visible news window', async () => {
  const { db } = server;
  const source = db.getRow('wires', wire)!;
  const fetchedAt = '2026-11-20T08:00:00Z';
  db.writeRow('wires', wire, { ...source.d, publishedAt: fetchedAt, fetchedAt }, source.p, null);
  const recalled = (await local.get(path(ep)).expect(200)).body.data.articles[0].source;
  expect(recalled).not.toHaveProperty('date');
  expect(recalled.retrievedAt).toEqual({ value: '2026-11-20T08:00:00.000Z', precision: 'instant' });
  const links = Array.from({ length: 18 }, (_, offset) => 'ais14-window-' + offset);
  for (const id of links) db.writeRow('news', id, { id, title: 'مصدر محلي مرتبط', stationId: 'gaza' }, 0, null);
  db.writeRow('episodes', 'ais14-bounded', { id: 'ais14-bounded', programId: program, title: 'حلقة بمواد عديدة', linkedNewsIds: links, topics: [
    { id: 'ais14-topic-past-window', title: 'محور لم تدركه عينة الحلقات', newsIds: [links[16]] },
  ] }, 0, null);
  const result = (await local.get(path('ais14-bounded')).expect(200)).body.data;
  expect(result.articles.map((item: { id: string }) => item.id)).toEqual(links.slice(0, 12));
  expect(result.gaps.map((item: { kind: string }) => item.kind)).not.toContain('topic-without-visible-news');
});
