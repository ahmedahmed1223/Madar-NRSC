import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { isArchivedOgraf } from '../../src/server/graphicsStudioDraftsRouter';

const root = '/api/v1/graphics-studio/drafts';
const header = { 'X-NRCS-Client': 'web' };
const source = (name: string) => JSON.stringify({
  name, schemaVersion: 1, aspectRatio: '16:9',
  layers: [{ id: 'shape', kind: 'shape', color: '#ffffff', width: 100, height: 50, x: 10, y: 20, startMs: 0, endMs: 1000 }],
});

it('lists a hundred independently editable designs and rejects a racing stale revision', async () => {
  const { app, close } = await createTestServer({ MADAR_GRAPHICS_STUDIO_DRAFTS: 'true' });
  try {
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const save = (id: number, revision: number, name: string) =>
      admin.put(root + '/qa-' + id).set(header).send({ revision, source: source(name) });
    for (let i = 0; i < 100; i++) await save(i, 0, 'هوية ' + i).expect(200);
    const ids = new Set<string>();
    for (let page = 1; page <= 5; page++) {
      const result = await admin.get(root).query({ page, pageSize: 20 }).expect(200);
      expect(result.body.total).toBe(100);
      for (const row of result.body.items) ids.add(row.id);
    }
    expect(ids.size).toBe(100);
    const names = ['هوية المساء', 'هوية الصباح'];
    const writes = await Promise.all(names.map(name => save(42, 1, name)));
    expect(writes.map(r => r.status).sort()).toEqual([200, 409]);
    const winner = await admin.get(root + '/qa-42').expect(200);
    expect(winner.body.source).toBe(source(names[writes.findIndex(r => r.status === 200)]));
  } finally { await close(); }
}, 60000);

it('pages fifty private designs beyond the legacy aggregate limit and never rewrites unrelated project bytes', async () => {
  const { app, db, close } = await createTestServer({ MADAR_GRAPHICS_STUDIO_DRAFTS: 'true' });
  try {
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const owner = (await admin.get('/api/v1/auth/me')).body.user.id;
    const index = 'graphicsStudio.drafts.owner:' + owner;
    const legacy = { id: 'legacy', name: 'مصدر قديم', source: source('مصدر قديم'), revision: 8, state: 'draft', updatedAt: new Date().toISOString() };
    db.setMeta(index, JSON.stringify([legacy]));
    const path = root + '/legacy';
    await admin.get(path).expect(200).expect(result => expect(result.body.source).toBe(legacy.source));
    const save = (id: string, revision: number, data: string) =>
      admin.put(root + '/' + id).set(header).send({ revision, source: data });
    const project = (name: string) => JSON.stringify({ id: 'demo', name, mainCompositionId: 'main',
      compositions: [{ id: 'main', padding: 'a'.repeat(90000) }] });
    for (let i = 0; i < 50; i++) await save('d-' + i, 0, project('شارة ' + i)).expect(200);
    expect(db.getMeta(index)!.length).toBeLessThan(30000);
    expect(db.getMeta(index)).not.toContain('"source":');
    const page = await admin.get(root).query({ page: 3, pageSize: 20, q: 'شاره' }).expect(200);
    expect(page.body.total).toBe(50);
    expect(page.body.items).toHaveLength(10);
    expect(page.body.items[9]).toMatchObject({ id: 'd-0' });
    expect(page.body.items[9]).not.toHaveProperty('source');
    const files = () => db.listMetadataWithPrefix('graphicsStudio.source:');
    const original = files().find(item => item.value === project('شارة 0'));
    expect(original).toBeDefined();
    await save('d-1', 1, project('شارة 0')).expect(200);
    expect(files().filter(item => item.value === project('شارة 0'))).toEqual([original]);
    expect(files().some(item => item.value === project('شارة 1'))).toBe(false);
    await admin.get(path).expect(200).expect(result => expect(result.body.source).toBe(legacy.source));
    const update = (data: object) => admin.post(path + '/manage').set(header).send({ revision: 8, ...data });
    await update({ action: 'categorize', category: 'تقارير' }).expect(200);
    await update({ action: 'favorite', favorite: true }).expect(200);
    const starred = await admin.get(root).query({ favorite: 'true', category: 'تقارير' }).expect(200);
    expect(starred.body.items.map((item: { id: string }) => item.id)).toEqual(['legacy']);
    const copy = await update({ action: 'duplicate' }).expect(201);
    expect(copy.body).toMatchObject({ revision: 1, name: 'نسخة مصدر قديم', category: 'تقارير' });
    expect(copy.body.id).not.toBe('legacy');
    await update({ action: 'archive' }).expect(200);
    await save('legacy', 8, source('اختبار')).expect(409);
    await admin.post(path + '/certification-candidates').set(header).send({ revision: 8 }).expect(409);
    expect((await admin.get(root).query({ folder: 'archive' })).body.items[0].id).toBe('legacy');
    await update({ action: 'trash' }).expect(200);
    expect((await admin.get(root).query({ folder: 'trash' })).body.items[0].id).toBe('legacy');
    await update({ action: 'restore' }).expect(200);
    await save('legacy', 8, source('مراجعة')).expect(200);
    await update({ action: 'trash' }).expect(409);
    const peer = await loginAgent(app, 'editor@akhbar.tv');
    await peer.post(path + '/manage').set(header).send({ revision: 9, action: 'archive' }).expect(404);
    const user = db.getRow('users', owner)!;
    db.writeRow('users', owner, { ...user.d, stationId: 'other' }, user.p, null);
    await admin.get(path).expect(404);
    await admin.get(root + '/d-0').expect(404);
  } finally { close(); }
}, 30000);

it('persists only declared local editorial mappings on the approved revision', async () => {
  const { app, db, close } = await createTestServer();
  try {
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const owner = (await admin.get('/api/v1/auth/me')).body.user.id;
    const user = db.getRow('users', owner)!;
    db.writeRow('users', owner, { ...user.d, stationId: 'gaza', departmentId: 'news' }, user.p, null);
    await admin.put('/api/v1/graphics-studio/settings').set(header).send({ revision: 0, requireIndependentReview: false }).expect(200);
    const path = root + '/local-fields';
    const keys = ['editor', 'writer', 'program', 'producer', 'episode', 'reporter', 'bulletin'];
    const template = { name: 'تعريف', schemaVersion: 1, aspectRatio: '16:9',
      layers: keys.map((field, i) => ({ id: 'label' + i, kind: 'text', value: 'قيمة', field, color: '#ffffff',
        alignment: 'right', direction: 'rtl', fontSize: 32, width: 400, height: 50, x: 10, y: i * 60, startMs: 0, endMs: 1000 })) };
    await admin.put(path).set(header).send({ revision: 0, source: JSON.stringify(template) }).expect(200);
    const { id } = (await admin.post(path + '/certification-candidates').set(header).send({ revision: 1 }).expect(201)).body;
    const review = root + '/review/' + owner + '/' + id;
    const { packageSha256 } = (await admin.get(review).expect(200)).body;
    await admin.post(review).set(header).send({ revision: 1, packageSha256 }).expect(200);
    const save = (mappings: { key: string; source: string }[]) => admin.put(root + '/editorial-defaults')
      .set(header).send({ candidateId: id, revision: 1, editorial: { version: 0, news: false, mappings } });
    await save([{ key: 'reporter', source: 'email' }]).expect(400);
    await save([{ key: 'unknown', source: 'reporter' }]).expect(400);
    const mappings = keys.map(key => ({ key, source: key }));
    await save(mappings).expect(200);
    await save(mappings).expect(409);
    expect((await admin.get(root + '/library').expect(200)).body.items[0].editorial).toEqual({ version: 1, news: false, mappings });
  } finally { close(); }
});

it('manages scoped approvals independently from drafts, counts visible occurrences and preserves pinned archives', async () => {
  const { app, db, close } = await createTestServer();
  try {
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const peer = await loginAgent(app, 'editor@akhbar.tv');
    const owner = (await admin.get('/api/v1/auth/me')).body.user.id;
    const editor = (await peer.get('/api/v1/auth/me')).body.user.id;
    for (const id of [owner, editor]) {
      const user = db.getRow('users', id)!;
      db.writeRow('users', id, { ...user.d, stationId: 'gaza', departmentId: 'news',
        ...(id === editor && { customPermissions: ['media.view', '!media.graphics_approve'] }) }, user.p, null);
    }
    await admin.put('/api/v1/graphics-studio/settings').set(header).send({ revision: 0, requireIndependentReview: false }).expect(200);
    const path = root + '/sample';
    await admin.put(path).set(header).send({ revision: 0, source: source('عنوان') }).expect(200);
    const { id } = (await admin.post(path + '/certification-candidates').set(header).send({ revision: 1 }).expect(201)).body;
    const review = root + '/review/' + owner + '/' + id;
    const { packageSha256 } = (await admin.get(review).expect(200)).body;
    await admin.post(review).set(header).send({ revision: 1, packageSha256 }).expect(200);
    await admin.put(path).set(header).send({ revision: 1, source: source('عنوان جديد') }).expect(200);
    const secondId = (await admin.post(path + '/certification-candidates').set(header).send({ revision: 2 }).expect(201)).body.id;
    const nextReview = root + '/review/' + owner + '/' + secondId;
    const { packageSha256: nextHash } = (await admin.get(nextReview).expect(200)).body;
    await admin.post(nextReview).set(header).send({ revision: 2, packageSha256: nextHash }).expect(200);
    await admin.post(path + '/manage').set(header).send({ revision: 2, action: 'trash' }).expect(200);
    const reference = { candidateId: id, revision: 1 };
    for (let n = 0; n < 100; n++) {
      db.writeRow('news', 'n-' + n, { id: 'n-' + n, stationId: 'gaza', approvedOgrafUsage: { reference },
        ografInstances: [{ reference }, { reference }] }, n, owner);
    }
    db.writeRow('news', 'foreign', { id: 'foreign', stationId: 'other', approvedOgrafUsage: { reference } }, 0, owner);
    db.writeRow('news', 'legacy', { id: 'legacy', stationId: 'gaza', approvedOgrafUsage: { reference } }, 0, owner);
    const library = root + '/library';
    const manage = library + '/' + id + '/manage';
    const update = (data: object) => admin.post(manage).set(header).send({ revision: 1, ...data });
    await update({ action: 'categorize', category: 'مقابلات' }).expect(200);
    await update({ action: 'favorite', favorite: true }).expect(200);
    const page = await admin.get(library).query({ page: 1, category: 'مقابلات', favorite: 'true' }).expect(200);
    expect(page.body.items).toMatchObject([{ id, revision: 1, usageCount: 301, revisionCount: 2 }]);
    const templateId = page.body.items[0].templateId;
    expect(templateId).toMatch(/^[a-f0-9]{64}$/);
    expect((await admin.get(library).query({ templateId })).body.items).toMatchObject([
      { id: secondId, templateId, name: 'عنوان جديد' }, { id, templateId, name: 'عنوان' },
    ]);
    expect((await peer.get(library).query({ favorite: 'true' })).body.items).toEqual([]);
    await peer.post(manage).set(header).send({ revision: 1, action: 'archive' }).expect(403);
    await update({ action: 'archive' }).expect(200);
    expect(isArchivedOgraf(db, reference)).toBe(true);
    expect((await admin.get(library)).body.items).toMatchObject([{ id: secondId }]);
    expect((await admin.get(library).query({ folder: 'archive' })).body.items[0].id).toBe(id);
    await peer.get(library + '/' + id + '/package').expect(200);
    const fields = await peer.get(library + '/' + id + '/editorial-fields').expect(200);
    expect(fields.body.document.name).toBe('عنوان');
    await update({ action: 'restore' }).expect(200);
    expect(isArchivedOgraf(db, reference)).toBe(false);
    const user = db.getRow('users', owner)!;
    db.writeRow('users', owner, { ...user.d, departmentId: 'other' }, user.p, null);
    await peer.get(library + '/' + id + '/package').expect(404);
    await update({ action: 'archive' }).expect(404);
  } finally { close(); }
});
