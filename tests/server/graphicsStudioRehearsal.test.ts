import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { privateGraphicsDirectory, graphicsCandidateMetaPrefix } from '../../src/server/graphicsCertificationArtifacts';

const root = '/api/v1/graphics-studio/drafts';
const rehearsal = root + '/rehearsal/items';
const source = JSON.stringify({
  name: 'تجربة خاصة', schemaVersion: 1, aspectRatio: '16:9',
  layers: [{ id: 'name', kind: 'text', value: 'عنوان الخبر', field: 'title', color: '#ffffff',
    alignment: 'right', direction: 'rtl', fontSize: 32, width: 400, height: 50, x: 10, y: 20, startMs: 0, endMs: 1000 }],
});

it('only rehearses intact current verified revisions for the creator without library access, sharing or self-approval', async () => {
  const { app, db, dir, close } = await createTestServer();
  try {
    const creator = await loginAgent(app, 'admin@akhbar.tv');
    const peer = await loginAgent(app, 'editor@akhbar.tv');
    const ownerId = (await creator.get('/api/v1/auth/me')).body.user.id;
    const peerId = (await peer.get('/api/v1/auth/me')).body.user.id;
    const updateUser = (id: string, fields: object) => {
      const row = db.getRow('users', id)!;
      db.writeRow('users', id, { ...row.d, ...fields }, row.p, null);
    };
    const scope = { stationId: 'gaza', departmentId: 'news' };
    updateUser(ownerId, scope);
    updateUser(peerId, { ...scope, customPermissions: ['news.view', 'news.create', 'media.upload', 'media.view', 'media.graphics_approve'] });
    const save = (draft: string, revision: number) =>
      creator.put(root + '/' + draft).set('X-NRCS-Client', 'web').send({ revision, source }).expect(200);
    const certify = async (draft: string) => {
      await save(draft, 0);
      const staged = await creator.post(root + '/' + draft + '/certification-candidates')
        .set('X-NRCS-Client', 'web').send({ revision: 1 }).expect(201);
      expect(staged.body.state).toBe('verified_evidence');
      return staged.body.id;
    };
    await request(app).get(rehearsal).expect(401);
    const id = await certify('private-test');
    const details = rehearsal + '/private-test/1';
    const ok = { items: [{ id, draftId: 'private-test', revision: 1, name: 'تجربة خاصة',
      fields: [{ key: 'title', label: 'عنوان الخبر', required: true, minLength: 1, maxLength: 240 }] }] };
    await creator.get(rehearsal).expect('Cache-Control', /no-store/).expect(200, ok);
    await creator.get(details).expect('Cache-Control', /no-store/).expect(200, {
      studioUrl: '', source, fields: ok.items[0].fields,
    });
    await creator.get(rehearsal + '/private-test/2').expect(404);
    await peer.get(details).query({ ownerId }).expect(404);
    await peer.get(rehearsal).query({ ownerId }).expect(200, { items: [] });
    await creator.get(root + '/library').expect(200, { items: [] });
    await creator.get(root + '/library/' + id + '/package').expect(404);
    const review = root + '/review/' + ownerId + '/' + id;
    await creator.post(review).set('X-NRCS-Client', 'web').send({ revision: 1 }).expect(403);
    for (const changed of [{ departmentId: 'other' }, { stationId: 'other' }]) {
      updateUser(ownerId, { ...scope, ...changed });
      await creator.get(rehearsal).expect(200, { items: [] });
      await creator.get(details).expect(404);
    }
    updateUser(ownerId, scope);
    await certify('stale');
    await save('stale', 1);
    const corruptId = await certify('corrupt');
    const ref = JSON.parse(db.getMeta(graphicsCandidateMetaPrefix + ownerId)!).find((c: { id: string }) => c.id === corruptId).artifactRef;
    await writeFile(join(dir, privateGraphicsDirectory, ref + '.zip'), 'broken');
    await creator.get(rehearsal).expect(200, ok);
    await creator.get(rehearsal + '/corrupt/1').expect(404);
    await creator.get(rehearsal + '/stale/1').expect(404);
    const { packageSha256 } = (await peer.get(review).expect(200)).body;
    await peer.post(review).set('X-NRCS-Client', 'web').send({ revision: 1, packageSha256 }).expect(200);
    await creator.get(rehearsal).expect(200, { items: [] });
    await creator.get(details).expect(404);
  } finally { close(); }
});
