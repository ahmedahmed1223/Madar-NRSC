import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { parseNewsDestinations } from '../../src/server/newsDestinations';

const site = { id: 'aqsa', stations: ['gaza'], endpoint: 'https://news.invalid/intake', publicOrigin: 'https://news.invalid',
  secret: 'test-'.repeat(10), publish: true };
const H = { 'X-NRCS-Client': 'web' };

describe('V9-03 approved external delivery', () => {
  it('keeps unconfigured sites off, validates endpoints without disclosing their credentials', () => {
    expect(parseNewsDestinations('')).toEqual([]);
    for (const endpoint of ['http://news.invalid', 'https://user:password@news.invalid', 'https://news.invalid/?token=secret']) {
      expect(() => parseNewsDestinations(JSON.stringify([{ ...site, endpoint }]))).toThrow(/^Invalid MADAR_NEWS_DESTINATIONS configuration$/);
    }
  });
  it('binds a click to an approved version, signs only public fields and retries with one key', async () => {
    const server = await createTestServer({ MADAR_NEWS_DESTINATIONS: JSON.stringify([site]) });
    try {
      const admin = await loginAgent(server.app, 'admin@akhbar.tv');
      const reporter = await loginAgent(server.app, 'journalist@akhbar.tv');
      const author = (await reporter.get('/api/v1/auth/me')).body.user;
      const news = { id: 'news-delivery-test', stationId: 'gaza', title: 'افتتاح مركز تجريبي', summary: 'تجربة', authorId: author.id,
        content: '<p>نص الخبر الكامل يحتوي على أكثر من عشر كلمات حتى يصلح للمراجعة والاعتماد في النظام</p>',
        internalNotes: 'never-share', status: 'APPROVED', updatedAt: new Date().toISOString() };
      const save = (patch = {}) => server.db.writeRow('news', news.id, { ...news, ...patch }, 1, null).v;
      const path = '/api/v1/news-delivery/' + news.id;
      const send = (version: number, mode = 'draft') => admin.post(path).set(H).send({ version, mode, site: 'aqsa' });
      const post = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('timeout'));
      await send(save({ status: 'DRAFT' })).expect(403);
      await send(save({ embargoUntil: '2099-01-01T00:00:00Z' })).expect(403);
      await send(save({ stationId: 'another' })).expect(403);
      const old = save();
      await send(old).expect(403);
      save({ status: 'UNDER_REVIEW' });
      const change = async (patch: object) => {
        const base = server.db.getRow('news', news.id)!;
        const result = (await admin.post('/api/v1/data/sync').set(H).send({ ops: [
          { c: 'news', id: news.id, op: 'upsert', baseV: base.v, d: { ...base.d, ...patch } },
        ] })).body.results[0];
        expect(result).toMatchObject({ ok: true });
        return result.row.v;
      };
      const version = await change({ status: 'APPROVED' });
      await send(old).expect(409);
      await send(version, 'publish').expect(403);
      await reporter.post(path).set(H).send({ version, mode: 'draft', site: 'aqsa' }).expect(403);
      const options = (await admin.get(path).expect(200)).body;
      expect(JSON.stringify(options)).not.toContain(site.secret);
      expect(options.sites[0].modes).toEqual({ draft: null });
      expect(post).not.toHaveBeenCalled();
      expect((await send(version).expect(200)).body.state).toBe('uncertain');
      const init = post.mock.calls[0][1]!;
      const headers = init.headers as Record<string, string>;
      expect(init.body).not.toContain('never-share');
      expect(headers['X-Madar-Signature']).toBe('sha256=' + createHmac('sha256', site.secret).update(headers['X-Madar-Timestamp'] + '.' + init.body).digest('hex'));
      const key = headers['Idempotency-Key'];
      post.mockResolvedValueOnce(Response.json({ key, state: 'draft', url: 'https://other.invalid/leak' }));
      expect((await send(version)).body.state).toBe('uncertain');
      post.mockResolvedValueOnce(Response.json({ key, state: 'draft', url: site.publicOrigin + '/draft/1' }));
      expect((await send(version)).body).toMatchObject({ state: 'draft', attempts: 3 });
      expect((post.mock.calls[2][1]?.headers as Record<string, string>)['Idempotency-Key']).toBe(key);
      expect((await send(version)).body.state).toBe('draft');
      expect(post).toHaveBeenCalledTimes(3);
      const published = await change({ status: 'PUBLISHED' });
      post.mockImplementationOnce(async (_, req) => Response.json({ key: JSON.parse(String(req?.body)).key, state: 'published', positions: ['home'] }));
      expect((await send(published, 'publish')).body.positions).toEqual(['home']);
      const changed = await change({ title: 'عنوان جديد بعد الاعتماد' });
      await send(changed, 'publish').expect(403);
      expect((await admin.get(path)).body.approvalRequired).toBe(true);
      await admin.post(path).set(H).send({ version: published, mode: 'approve' }).expect(409);
      await reporter.post(path).set(H).send({ version: changed, mode: 'approve' }).expect(403);
      await admin.post(path).set(H).send({ version: changed, mode: 'approve' }).expect(200);
      expect(post).toHaveBeenCalledTimes(4);
      expect((await admin.get(path)).body.approvalRequired).toBe(false);
    } finally { vi.restoreAllMocks(); server.close(); }
  });

  it('requires an active breaking window, permission and a fresh actor inside the claim, even on retries', async () => {
    const server = await createTestServer({ MADAR_NEWS_DESTINATIONS: JSON.stringify([site]) });
    try {
      const admin = await loginAgent(server.app, 'admin@akhbar.tv');
      const publisher = await loginAgent(server.app, 'journalist@akhbar.tv');
      const actor = (await publisher.get('/api/v1/auth/me')).body.user;
      const profile = server.db.getRow('users', actor.id)!;
      server.db.writeRow('users', actor.id, { ...profile.d, customPermissions: ['news.publish', '!news.breaking_push'] }, profile.p, null);
      const item = { id: 'news-delivery-urgent', stationId: 'gaza', title: 'مركز تجريبي جديد', status: 'PUBLISHED',
        content: 'نص الخبر الكامل يحتوي على أكثر من عشر كلمات حتى يصلح للمراجعة والاعتماد في النظام',
        isBreaking: true, breakingUntil: new Date(Date.now() + 60_000).toISOString() };
      const version = server.db.writeRow('news', item.id, item, 1, null).v;
      const path = '/api/v1/news-delivery/' + item.id;
      const send = (user: typeof admin) => user.post(path).set(H).send({ version, mode: 'publish', site: 'aqsa' });
      const post = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('timeout'));
      await admin.post(path).set(H).send({ mode: 'approve', version }).expect(200);
      expect((await publisher.get(path).expect(200)).body.blockedReason).toContain('العاجلة');
      await send(publisher).expect(403);
      const getSession = server.db.getSession.bind(server.db);
      const session = vi.spyOn(server.db, 'getSession').mockImplementation((id, hold) => hold ? null : getSession(id));
      await send(admin).expect(403);
      session.mockRestore();
      expect(post).not.toHaveBeenCalled();
      expect((await send(admin).expect(200)).body.state).toBe('uncertain');
      expect(JSON.parse(String(post.mock.calls[0][1]?.body)).breaking).toBe(true);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
      await send(admin).expect(403);
      clock.mockRestore();
      expect(post).toHaveBeenCalledOnce();
    } finally { vi.restoreAllMocks(); server.close(); }
  });

  it('does not use the legacy approval action to bypass station review or the public delivery opt-in', async () => {
    const server = await createTestServer({ MADAR_NEWS_DESTINATIONS: JSON.stringify([{ ...site, publish: undefined }]) });
    try {
      const admin = await loginAgent(server.app, 'admin@akhbar.tv');
      const settings = server.db.getRow('settings', 'singleton')!;
      const item = { id: 'legacy-review', stationId: 'gaza', title: 'قصة قديمة للاختبار', status: 'PUBLISHED',
        content: 'نص الخبر الكامل يحتوي على أكثر من عشر كلمات حتى يصلح للمراجعة والاعتماد في النظام',
        approvedById: 'imported', approvedAt: new Date().toISOString() };
      const version = server.db.writeRow('news', item.id, item, 1, null).v;
      const path = '/api/v1/news-delivery/' + item.id;
      const post = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected delivery'));
      server.db.writeRow('settings', settings.id, { ...settings.d, editorialByStation: {
        gaza: { newsApprovalPolicy: 'independent' },
      } }, settings.p, null);
      expect((await admin.get(path).expect(200)).body.blockedReason).toContain('تدقيق');
      await admin.post(path).set(H).send({ mode: 'approve', version }).expect(403);
      server.db.writeRow('settings', settings.id, settings.d, settings.p, null);
      await admin.post(path).set(H).send({ mode: 'approve', version }).expect(200);
      expect((await admin.get(path).expect(200)).body.sites[0].modes).toEqual({ draft: null });
      await admin.post(path).set(H).send({ mode: 'publish', site: 'aqsa', version }).expect(403);
      expect(post).not.toHaveBeenCalled();
    } finally { vi.restoreAllMocks(); server.close(); }
  });
});
