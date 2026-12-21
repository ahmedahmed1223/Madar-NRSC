import { join } from 'node:path';
import { tmpdir } from 'node:os';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import * as worker from '../../src/server/graphicsWorkerQueue';

const route = '/api/v1/graphics-studio/settings';
const drafts = '/api/v1/graphics-studio/drafts';
const origin = 'https://studio.example.org';
const config = { APP_URL: 'https://news.example.org', MADAR_OGRAF_STUDIO_URL: origin + '/' };
const options = { revision: 0, enabled: true, certificationEnabled: false, studioUrl: origin + '/editor/' };
const external = JSON.stringify({ name: 'تجربة', id: 'project', mainCompositionId: 'main', compositions: [{ id: 'main' }] });

it('enforces admin permission, exact trusted HTTPS origin, concurrent edits and a redacted settings audit', async () => {
  const { app, db, close } = await createTestServer(config);
  try {
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const editor = await loginAgent(app, 'editor@akhbar.tv');
    await request(app).get(route).expect(401);
    await editor.get(route).expect(403);
    await editor.put(route).set('X-NRCS-Client', 'web').send(options).expect(403);
    await admin.get(route).expect(200, { ...options, requireIndependentReview: true, studioUrl: origin + '/', allowedOrigins: [origin], workerStatus: 'unconfigured' });
    const save = (data: object) => admin.put(route).set('X-NRCS-Client', 'web').send({ ...options, ...data });
    for (const studioUrl of [origin + '.evil.org', origin + ':4000', origin + '/?secret=hidden', origin + '/#hash',
      'https://user@studio.example.org', 'http://studio.example.org', 'https://news.example.org', '']) {
      await save({ studioUrl }).expect(400);
    }
    await save({ workerStatus: 'ready' }).expect(400);
    await save({ certificationEnabled: true }).expect(409);
    const race = await Promise.all([save({}), save({})]);
    expect(race.map(r => r.status).sort()).toEqual([200, 409]);
    const current = (await admin.get(route).expect(200)).body;
    expect(current).toEqual({ ...options, revision: 1, requireIndependentReview: true, allowedOrigins: [origin], workerStatus: 'unconfigured', updatedAt: expect.any(String) });
    expect((await editor.get(drafts)).body.studioUrl).toBe(options.studioUrl);
    const audits = db.listCollection('auditLogs').filter(r => r.d.actionType === 'GRAPHICS_STUDIO_SETTINGS_UPDATED');
    expect(audits).toHaveLength(1);
    expect(audits[0].d.userId).toBe((await admin.get('/api/v1/auth/me')).body.user.id);
    expect(JSON.stringify(audits)).not.toContain(origin);
  } finally { close(); }
});

it('defaults legacy settings to independent review and restricts policy changes to real admins', async () => {
  const { app, db, close } = await createTestServer(config);
  try {
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const editor = await loginAgent(app, 'editor@akhbar.tv');
    const id = (await editor.get('/api/v1/auth/me')).body.user.id;
    const row = db.getRow('users', id)!;
    db.writeRow('users', id, { ...row.d, customPermissions: ['system.settings', 'media.graphics_approve'] }, row.p, null);
    db.setMeta('graphicsStudio.settings.v1', JSON.stringify({ ...options, revision: 7, updatedAt: new Date().toISOString() }));
    expect((await editor.get(route).expect(200)).body.requireIndependentReview).toBe(true);
    const save = (agent: typeof admin, data: object) => agent.put(route).set('X-NRCS-Client', 'web').send(data);
    const change = { revision: 7, requireIndependentReview: false };
    await save(editor, change).expect(403);
    await save(editor, { ...options, ...change }).expect(403);
    await save(admin, { ...change, requireIndependentReview: 'false' }).expect(400);
    const updated = (await save(admin, change).expect(200)).body;
    expect(updated).toMatchObject({ ...options, revision: 8, requireIndependentReview: false });
    await save(admin, change).expect(409);
    await save(editor, { ...options, revision: 8, enabled: false }).expect(200);
    expect((await admin.get(route)).body).toMatchObject({ revision: 9, enabled: false, requireIndependentReview: false });
    await save(editor, { revision: 9, requireIndependentReview: true }).expect(403);
    await save(admin, { ...options, revision: 9, requireIndependentReview: true }).expect(200);
    expect((await admin.get(route)).body.requireIndependentReview).toBe(true);
    const logs = db.listCollection('auditLogs').filter(r => r.d.actionType === 'GRAPHICS_STUDIO_SETTINGS_UPDATED');
    expect(logs).toHaveLength(3);
    expect(logs.some(r => r.d.details.includes('المراجعة المستقلة'))).toBe(true);
  } finally { close(); }
});

it('keeps native use and recovery saves available, enforces external switches and rechecks worker health', async () => {
  const directory = join(tmpdir(), 'private-test-queue');
  const { app, db, close } = await createTestServer({ ...config, MADAR_OGRAF_WORKER_QUEUE: directory });
  try {
    const status = vi.spyOn(worker, 'graphicsWorkerStatus').mockResolvedValue('ready');
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const owner = (await admin.get('/api/v1/auth/me')).body.user.id;
    const row = db.getRow('users', owner)!;
    db.writeRow('users', owner, { ...row.d, stationId: 'gaza', departmentId: 'news' }, row.p, null);
    const save = (id: string, revision: number, source = external) =>
      admin.put(drafts + '/' + id).set('X-NRCS-Client', 'web').send({ revision, source });
    const stage = (id: string, revision: number) =>
      admin.post(drafts + '/' + id + '/certification-candidates').set('X-NRCS-Client', 'web').send({ revision });
    const update = (revision: number, enabled: boolean, certificationEnabled: boolean) =>
      admin.put(route).set('X-NRCS-Client', 'web').send({ ...options, revision, enabled, certificationEnabled }).expect(200);
    await save('old', 0).expect(200);
    await update(0, false, false);
    expect((await admin.get(drafts)).body).not.toHaveProperty('studioUrl');
    await save('new', 0).expect(403);
    await save('old', 1).expect(200);
    await stage('old', 2).expect(403);
    await save('native', 0, JSON.stringify({ name: 'شارة', schemaVersion: 1, aspectRatio: '16:9',
      layers: [{ id: 'bg', kind: 'shape', color: '#112233', x: 0, y: 0, width: 100, height: 30, startMs: 0, endMs: 1000 }] })).expect(200);
    expect((await stage('native', 1).expect(201)).body.state).toBe('verified_evidence');
    await update(1, true, false);
    await save('new', 0).expect(200);
    await stage('old', 2).expect(403);
    expect((await admin.get(drafts)).body).not.toHaveProperty('isolatedCertification');
    await update(2, true, true);
    expect((await admin.get(drafts)).body.isolatedCertification).toBe(true);
    status.mockResolvedValue('offline');
    expect((await admin.get(drafts)).body).not.toHaveProperty('isolatedCertification');
    await stage('old', 2).expect(503);
    await admin.get(drafts + '/old/certification-candidates').expect(200, { items: [] });
    const response = await admin.get(route).expect(200);
    expect(response.body.workerStatus).toBe('offline');
    expect(response.text).not.toContain(directory);
    const changed = await admin.put(route).set('X-NRCS-Client', 'web')
      .send({ revision: 3, requireIndependentReview: false }).expect(200);
    expect(changed.body).toMatchObject({ ...response.body, revision: 4, updatedAt: expect.any(String), requireIndependentReview: false });
    status.mockResolvedValue('ready');
    expect((await admin.get(drafts)).body.isolatedCertification).toBe(true);
  } finally { vi.restoreAllMocks(); close(); }
});
