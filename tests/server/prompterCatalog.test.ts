import request from 'supertest';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const catalog = '/api/v1/prompter/catalog';
const script = '/api/v1/prompter/script';
const date = '2041-08-06';
const at = date + 'T12:00:00.000Z';
const day = { date, kind: 'bulletin' };
const show = { ...day, id: 'noon' };
const episode = { date, kind: 'episode', id: 'ep' };
const approval = { stepId: 'editor', byId: 'usr-2', byName: 'محرر', at };
const aiReview = { byId: 'usr-2', byName: 'محرر', at, version: 1 };
let server: Awaited<ReturnType<typeof createTestServer>>;
let presenter: Awaited<ReturnType<typeof loginAgent>>;

function patch(collection: 'settings' | 'users' | 'programs' | 'episodes' | 'bulletins' | 'bulletinStories', id: string, attrs: object) {
  const row = server.db.getRow(collection, id);
  server.db.writeRow(collection, id, { id, ...row?.d, ...attrs }, row?.p ?? 0, null);
}
function bulletin(id: string, attrs = {}) {
  patch('bulletins', id, { stationId: 'gaza', title: 'سرّي', date, startTime: '12:00', status: 'PLANNING',
    anchors: ['سرّي'], notes: 'سرّي', ...attrs });
}
function story(id: string, attrs = {}) {
  patch('bulletinStories', id, { bulletinId: show.id, rank: 20, slug: 'سرّي', type: 'READER', script: 'سرّي',
    status: 'APPROVED', approvedById: 'usr-2', approvedAt: at, approvals: [approval], directorNotes: 'سرّي',
    customFieldValues: { hidden: 'سرّي' }, graphics: [{ lines: ['سرّي'] }], ...attrs });
}
function program() {
  patch('programs', 'p', { stationId: 'gaza', name: 'سرّي', template: { segments: [{ scriptText: 'سرّي' }] } });
  patch('episodes', 'ep', { programId: 'p', title: '<b>مساء غزة</b>', status: 'READY_FOR_BROADCAST', startTime: '18:00',
    broadcastDate: at, introScript: 'سرّي', presenterNotes: 'سرّي', directorNotes: 'سرّي', questions: [{ questionText: 'سرّي' }],
    rundown: [
      { id: 'intro', episodeId: 'ep', segmentType: 'INTRO', title: 'مقدّمة', scriptText: '<b>أهلًا</b> بالجميع', notes: 'سرّي', script: 'سرّي' },
      { id: 'empty', episodeId: 'ep', title: 'فاصل', scriptText: '', script: 'سرّي' },
      { id: 'end', episodeId: 'ep', segmentType: 'OUTRO', title: 'ختام', script: '[كاميرا] إلى اللقاء' },
    ] });
}

beforeEach(async () => {
  server = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  for (const id of ['usr-2', 'usr-3', 'usr-5']) patch('users', id, { stationId: 'gaza' });
  presenter = await loginAgent(server.app, 'presenter@akhbar.tv');
  bulletin('noon', { title: '<i>نشرة الظهر</i>' });
  story('lead', { slug: '<b>العناوين</b>', script: 'فلسطين اليوم' });
});
afterEach(() => server.close());

it('only includes explicit presenter cues on approved readable stories, outside narration and catalog', async () => {
  patch('bulletinStories','lead',{presenterNote:'  توقّف لحظة [خاص [للكنترول] فقط]\nثم تابع [سري  ',directorNotes:'اتصال داخلي'});
  story('unreviewed',{status:'DRAFT', presenterNote:'مسودة التوجيه'});
  story('hidden',{hidden:true, presenterNote:'توجيه مخفي'});
  story('stale',{aiAssisted:true, presenterNote:'سحب المراجعة'});
  const index = await presenter.get(catalog).query(day).expect(200);
  expect(index.text).not.toContain('توقّف');
  const copy = await presenter.get(script).query({...day,id:'noon'}).expect(200);
  expect(copy.body.items.find(item => item.id === 'lead')).toEqual({
    id:'lead', title:'العناوين', text:'فلسطين اليوم', presenterNote:'توقّف لحظة ثم تابع',
  });
  expect(copy.text).not.toMatch(/اتصال داخلي|مسودة التوجيه|توجيه مخفي|سحب المراجعة/);
  patch('bulletinStories','lead',{presenterNote:'س'.repeat(301)});
  expect((await presenter.get(script).query({...day,id:'noon'}).expect(200)).text).not.toContain('presenterNote');
});

it('returns a time-sorted metadata-only catalog and signed presenter copy in rundown order', async () => {
  bulletin('early', { startTime: '07:00', title: 'الصباح' });
  story('early-1', { bulletinId: 'early' });
  story('intro', { rank: 10, slug: 'أخبار', aiAssisted: true, aiReview,
    script: '<p>مرحبًا [كاميرا ٢] بكم</p><p>غزّة &amp; القدس<br>اليوم</p>' +
      '<script>سرّي</script><style>سرّي</style><!--سرّي--><span hidden>سرّي</span><div style="display:none">سرّي</div>' +
      '<div data-comment><b>سرّي</b></div><i class="a sr-only b">سرّي</i><div class="hidden">سرّي</div>' +
      '<p style="opacity:0.00!important">سرّي</p><b style="visibility:hidden">سرّي</b><span aria-hidden="true">سرّي</span>' });
  let rank = 30;
  for (const [id, attrs] of Object.entries({
    draft: { status: 'DRAFT' }, ready: { status: 'READY' }, hidden: { hidden: true }, break: { type: 'BREAK', slug: 'فاصل' },
    floated: { floated: true }, killed: { killed: true }, ai: { aiAssisted: true }, badStamp: { approvedAt: undefined },
    waiting: { approvals: [] }, direction: { script: '[سرّي]', slug: 'مقدّمة' }, deleted: { deletedAt: at },
    mismatch: { stationId: 'beirut' }, group: { type: 'GROUP' },
  })) story(id, { rank: rank++, ...attrs });
  const rev = server.db.currentRev();
  const list = await presenter.get(catalog).query(day).expect(200).expect('Cache-Control', /no-store/);
  expect(list.body).toEqual({ items: [{ id: 'early', title: 'الصباح', time: '07:00' }, { id: 'noon', title: 'نشرة الظهر', time: '12:00' }] });
  const result = await presenter.get(script).query(show).expect(200).expect('Cache-Control', /no-store/);
  expect(result.body).toEqual({ version: 1, title: 'نشرة الظهر', active: 0, items: [
    { id: 'intro', title: 'أخبار', text: 'مرحبًا بكم\nغزّة & القدس\nاليوم' },
    { id: 'lead', title: 'العناوين', text: 'فلسطين اليوم' },
    { id: 'draft', title: 'فقرة 3', text: '⟨القصة بانتظار اعتماد محرر النشرة⟩' },
    { id: 'ready', title: 'فقرة 4', text: '⟨القصة بانتظار اعتماد محرر النشرة⟩' },
    { id: 'break', title: 'فاصل', text: '' },
    { id: 'ai', title: 'فقرة 6', text: '⟨القصة بانتظار اعتماد محرر النشرة⟩' },
    { id: 'badStamp', title: 'فقرة 7', text: '⟨القصة بانتظار اعتماد محرر النشرة⟩' },
    { id: 'waiting', title: 'فقرة 8', text: '⟨القصة بانتظار اعتماد محرر النشرة⟩' },
    { id: 'direction', title: 'مقدّمة', text: '' },
  ] });
  expect(result.text).not.toMatch(/سرّي|<|>|كاميرا/);
  expect(server.db.currentRev()).toBe(rev);
});

it('preserves comparisons and decodes visible entities exactly once in the presenter copy', async () => {
  patch('bulletins', 'noon', { title: 'الأرقام 2 < 4 ثم 6 > 1' });
  patch('bulletinStories', 'lead', {
    slug: '<b>5 &lt; 10 و20 &gt; 3</b>',
    script: '<p>2 < 4 ثم 6 > 1</p><p>5 &#60; 10 و20 &#62; 3<br>الرمزان &amp;lt; و&amp;gt;</p>' +
      '<span data-comment>سرّي &lt; 9</span><aside>سرّي</aside><div hidden><p>سرّي</p></div>',
  });
  const list = await presenter.get(catalog).query(day).expect(200);
  expect(list.body.items[0].title).toBe('الأرقام 2 < 4 ثم 6 > 1');
  const result = await presenter.get(script).query(show).expect(200);
  expect(result.body.items).toEqual([
    { id: 'lead', title: '5 < 10 و20 > 3', text: '2 < 4 ثم 6 > 1\n5 < 10 و20 > 3\nالرمزان &lt; و&gt;' },
  ]);
});

it('rechecks same-station visibility and approvals when the chosen row is opened', async () => {
  const unknown = await presenter.get(script).query({ ...show, id: 'missing' }).expect(404);
  for (const [id, attrs] of Object.entries({ foreign: { stationId: 'beirut' }, orphan: { stationId: undefined },
    conflict: { ownerStationId: 'beirut' }, old: { date: '2041-08-05' }, trash: { deletedAt: at } })) {
    bulletin(id, attrs);
    story(id + '-1', { bulletinId: id });
  }
  expect((await presenter.get(catalog).query(day).expect(200)).body.items.map(item => item.id)).toEqual(['noon']);
  patch('bulletins', 'noon', { approvalSteps: [{ id: 'editor', kind: 'BULLETIN_EDITOR' }, { id: 'chief', kind: 'CHIEF' }] });
  for (const id of ['noon', 'foreign', 'orphan', 'conflict', 'old', 'trash']) {
    expect((await presenter.get(script).query({ ...show, id }).expect(404)).body).toEqual(unknown.body);
  }
  expect((await presenter.get(catalog).query(day).expect(200)).body).toEqual({ items: [] });
  patch('bulletinStories', 'lead', { approvals: [approval, { ...approval, stepId: 'chief' }] });
  await presenter.get(script).query(show).expect(200);
  patch('bulletinStories', 'lead', { status: 'READY' });
  await presenter.get(script).query(show).expect(404);
});

it('reads only the approved episode rundown and checks its parent programme and human review', async () => {
  program();
  const get = () => presenter.get(script).query(episode);
  const list = () => presenter.get(catalog).query({ kind: 'episode', date });
  expect((await list().expect(200)).body).toEqual({ items: [{ id: 'ep', title: 'مساء غزة', time: '18:00' }] });
  expect((await get().expect(200)).body).toEqual({ version: 1, title: 'مساء غزة', active: 0, items: [
    { id: 'intro', title: 'مقدّمة', text: 'أهلًا بالجميع' }, { id: 'empty', title: 'فاصل', text: '' },
    { id: 'end', title: 'ختام', text: 'إلى اللقاء' },
  ] });
  for (const attrs of [{ status: 'READY' }, { status: 'CANCELLED' }, { introAiAssisted: true },
    { stationId: 'beirut' }, { questions: [{ aiAssisted: true }] }, { programId: 'missing' },
    { rundown: [{ id: 'mixed', episodeId: 'another', scriptText: 'سرّي' }] }]) {
    patch('episodes', 'ep', attrs);
    await get().expect(404);
    expect((await list().expect(200)).body).toEqual({ items: [] });
    patch('episodes', 'ep', { stationId: undefined, introAiAssisted: undefined });
    program();
  }
  patch('episodes', 'ep', { introAiAssisted: true, aiReview, status: 'ON_AIR' });
  expect((await get().expect(200)).text).not.toContain('سرّي');
  patch('users', 'usr-5', { customPermissions: ['!programs.view'] });
  await get().expect(404);
  patch('users', 'usr-5', { customPermissions: [] });
  for (const attrs of [{ stationId: 'beirut' }, { stationId: undefined }, { stationId: 'gaza', deletedAt: at }]) {
    patch('programs', 'p', attrs);
    await get().expect(404);
  }
});

it('requires login, rejects ambiguous inputs and enforces delegated permissions per show type', async () => {
  program();
  for (const path of [catalog, script]) await request(server.app).get(path).expect(401).expect('Cache-Control', /no-store/);
  for (const data of [day, { ...show, date: '2041-02-30' }, { ...show, kind: 'other' }, { ...show, id: ['a', 'b'] },
    { ...show, stationId: 'gaza' }, { ...show, id: '../raw' }]) await presenter.get(script).query(data).expect(400);
  await presenter.get(catalog).query(show).expect(400);
  const writer = await loginAgent(server.app, 'journalist@akhbar.tv');
  const editor = await loginAgent(server.app, 'editor@akhbar.tv');
  await writer.get(catalog).query(day).expect(403);
  await editor.get(script).query(show).expect(200);
  patch('users', 'usr-3', { customPermissions: ['bulletins.approve'] });
  await writer.get(script).query(show).expect(200);
  await writer.get(script).query(episode).expect(403);
  patch('users', 'usr-3', { customPermissions: ['rundown.presenter_teleprompter'] });
  await writer.get(script).query(episode).expect(200);
  patch('users', 'usr-3', { customPermissions: ['!rundown.view', 'rundown.presenter_teleprompter'] });
  await writer.get(script).query(show).expect(403);
  patch('users', 'usr-5', { managedGroupIds: ['region'], stationScopeIds: ['beirut'] });
  await presenter.get(catalog).query(day).expect(403);
  patch('users', 'usr-5', { stationScopeIds: undefined });
  patch('settings', 'singleton', { moduleAccess: { bulletins: { mode: 'everyone', scopes: [{ stationId: 'gaza', mode: 'disabled' }] } } });
  await presenter.get(script).query(show).expect(403);
  await presenter.get(script).query(episode).expect(200);
  patch('users', 'usr-5', { stationId: undefined });
  await presenter.get(script).query(episode).expect(403);
});

it('never silently clips a script beyond the shared reader limits', async () => {
  program();
  patch('episodes', 'ep', { rundown: [{ id: 'long', episodeId: 'ep', title: 'فقرة', scriptText: 'س'.repeat(40001) }] });
  await presenter.get(script).query(episode).expect(413);
});

it('preserves the signed legacy copy, exact JSON field order and slot numbers of the demo rundown', async () => {
  const id = 'bul-demo-main';
  const query = { id, date: server.db.getRow('bulletins', id)!.d.date, kind: 'bulletin' };
  await presenter.get(script).query(query).expect(404);
  patch('bulletins', id, { stationId: 'gaza' });
  const response = await presenter.get(script).query(query).expect(200);
  const items = [
    { id: 'bst-demo-1', title: 'العناوين', text: server.db.getRow('bulletinStories', 'bst-demo-1')!.d.script },
    { id: 'bst-demo-2', title: 'فقرة 2', text: '⟨القصة بانتظار اعتماد محرر النشرة⟩' },
    { id: 'bst-demo-3', title: 'فقرة 3', text: '⟨القصة بانتظار اعتماد محرر النشرة⟩' },
    { id: 'bst-demo-4', title: 'فاصل', text: '' },
    { id: 'bst-demo-5', title: 'فقرة 5', text: '⟨القصة بانتظار اعتماد محرر النشرة⟩' },
    { id: 'bst-demo-7', title: 'فقرة 6', text: '⟨القصة بانتظار اعتماد محرر النشرة⟩' },
  ];
  expect(JSON.stringify(response.body.items)).toBe(JSON.stringify(items));
  patch('bulletinStories', 'bst-demo-1', { script: '[كاميرا فقط]' });
  await presenter.get(script).query(query).expect(404);
});
