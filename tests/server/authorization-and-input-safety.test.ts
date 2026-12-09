import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestServer, DEMO_PASSWORD, listen, loginAgent } from '../helpers';
import { StoredSecrets } from '../../src/server/storedSecrets';
import { WORK_ONLY_ROLE_PRESETS } from '../../src/shared/rbac';

const H = { 'X-NRCS-Client': 'web' };

const servers: Awaited<ReturnType<typeof createTestServer>>[] = [];
async function fixture(env: Record<string, string> = {}) {
  const s = await createTestServer(env);
  servers.push(s);
  return s;
}

afterEach(() => {
  while (servers.length) servers.pop()!.close();
});

describe('Authorization, input safety, and workspace boundaries', () => {
  it('S-1: blocks low-privilege users from sending cross-user or broadcast alerts and stamps senderId', async () => {
    const server = await fixture();
    const viewer = await loginAgent(server.app, 'trainee@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');

    const forgedToColleague = await viewer.post('/api/v1/data/sync').set(H).send({
      ops: [{
        c: 'notifications', op: 'upsert', id: 'forged-to-admin',
        d: { userId: 'usr-1', senderId: 'usr-1', title: 'إشعار مزيف', urgent: true, category: 'assignment' },
      }],
    });
    expect(forgedToColleague.body.results[0].ok).toBe(false);
    expect(forgedToColleague.body.results[0].code).toBe('FORBIDDEN');

    const forgedBroadcast = await viewer.post('/api/v1/data/sync').set(H).send({
      ops: [{
        c: 'notifications', op: 'upsert', id: 'forged-broadcast',
        d: { userId: 'all', title: 'بلاغ عام مزيف', urgent: true, category: 'system' },
      }],
    });
    expect(forgedBroadcast.body.results[0].ok).toBe(false);
    expect(forgedBroadcast.body.results[0].code).toBe('FORBIDDEN');

    const legitimate = await editor.post('/api/v1/data/sync').set(H).send({
      ops: [{
        c: 'notifications', op: 'upsert', id: 'valid-alert-1',
        d: { userId: 'usr-6', senderId: 'usr-1', title: 'تنبيه صحيح', category: 'assignment' },
      }],
    });
    expect(legitimate.body.results[0].ok).toBe(true);
    const saved = server.db.getRow('notifications', 'valid-alert-1')!;
    expect(saved.d.senderId).toBe('usr-2'); // stamped from actor, never spoofed
    expect(saved.d.isRead).toBe(false);

    // Recipient cannot tamper title/urgent on received notification
    const reporter = await loginAgent(server.app, 'reporter@akhbar.tv');
    const tamper = await reporter.post('/api/v1/data/sync').set(H).send({
      ops: [{ c: 'notifications', op: 'upsert', id: saved.id, baseV: saved.v, d: { ...saved.d, title: 'عنوان معدل' } }],
    });
    expect(tamper.body.results[0].ok).toBe(false);
    expect(tamper.body.results[0].code).toBe('FORBIDDEN');
  });

  it('S-2: blocks self-reset on admin password/2FA endpoints and scopes station manager revocations', async () => {
    const server = await fixture();
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');

    const selfPw = await admin.post('/api/v1/users/usr-1/password').set(H).send({ generate: true });
    expect(selfPw.status).toBe(403);

    const self2fa = await admin.post('/api/v1/users/usr-1/2fa/reset').set(H).send({});
    expect(self2fa.status).toBe(403);

    // Scoped station manager with users.suspend_delete cannot revoke outside station
    const baseUser = server.db.getRow('users', 'usr-3')!.d;
    const credHash = server.db.getCredentials('usr-3')!.passwordHash;
    server.db.writeRow('roles', 'role-scoped-sec', {
      id: 'role-scoped-sec', roleCode: 'SCOPED_SEC', nameAr: 'أمن محطة', nameEn: 'Scoped Sec',
      permissions: ['users.view', 'users.suspend_delete', 'users.create'],
    }, 0, null);
    server.db.writeRow('users', 'usr-sec-a', {
      ...baseUser, id: 'usr-sec-a', email: 'sec-a@example.test', role: 'JOURNALIST',
      customRoleId: 'role-scoped-sec', stationId: 'st-1',
    }, 50, null);
    server.db.setPassword('usr-sec-a', 'sec-a@example.test', credHash, false);
    server.db.writeRow('users', 'usr-st-b', {
      ...baseUser, id: 'usr-st-b', email: 'st-b@example.test', role: 'JOURNALIST', stationId: 'st-other',
    }, 51, null);

    const secAgent = await loginAgent(server.app, 'sec-a@example.test', DEMO_PASSWORD);
    const crossRevoke = await secAgent.post('/api/v1/admin/sessions/revoke').set(H).send({ userId: 'usr-st-b' });
    expect(crossRevoke.status).toBe(403);
    const cross2fa = await secAgent.post('/api/v1/users/usr-st-b/2fa/reset').set(H).send({});
    expect(cross2fa.status).toBe(403);
  });

  it('S-3: rejects WITH RECURSIVE, oversized SQL, and active-broadcast SQL console queries', async () => {
    const server = await fixture({ ENABLE_SQL_CONSOLE: 'true' });
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');

    const rec = await admin.post('/api/v1/db/query').set(H).send({
      query: 'WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM cnt) SELECT x FROM cnt',
    });
    expect(rec.body.success).toBe(false);
    expect(rec.body.data.error).toContain('WITH RECURSIVE');

    const tooLong = await admin.post('/api/v1/db/query').set(H).send({
      query: 'SELECT ' + '1+'.repeat(6000) + '1',
    });
    expect(tooLong.body.success).toBe(false);
    expect(tooLong.body.data.error).toContain('10,000');

    // Active broadcast blocks SQL console with 409 AIR_ACTIVE
    server.db.writeRow('episodes', 'ep-live-sql', { id: 'ep-live-sql', title: 'حلقة حية', status: 'ON_AIR' }, 0, null);
    server.db.writeRow('onAir', 'air-sql', { id: 'air-sql', episodeId: 'ep-live-sql', status: 'LIVE', startedAt: new Date().toISOString() }, 0, null);
    const duringLive = await admin.post('/api/v1/db/query').set(H).send({ query: 'SELECT 1' });
    expect(duringLive.status).toBe(409);
    expect(duringLive.body.code).toBe('AIR_ACTIVE');
  });

  it('S-4: encrypts offline_air_signing_key via StoredSecrets', () => {
    const secrets = new StoredSecrets({ key: '0123456789abcdef'.repeat(4) });
    const encoded = secrets.encodeMeta('offline_air_signing_key', 'raw-signing-secret');
    expect(encoded.startsWith('enc:v1:')).toBe(true);
    expect(secrets.decodeMeta('offline_air_signing_key', encoded)).toBe('raw-signing-secret');
  });

  it('S-5: enforces target existence and parent canRead ACL on news/episode comments', async () => {
    const server = await fixture();
    server.db.writeRow('news', 'nws-secret-1', { id: 'nws-secret-1', title: 'خبر سري', status: 'DRAFT', authorId: 'usr-2' }, 0, null);
    server.db.writeRow('comments', 'cmt-news-1', {
      id: 'cmt-news-1', target: { kind: 'news', id: 'nws-secret-1', title: 'خبر سري' },
      text: 'ملاحظة على الخبر', mentions: [], authorId: 'usr-2', authorName: 'editor', createdAt: new Date().toISOString(),
    }, 0, null);

    // MONTAGE lacks news.view once news module is disabled or without news.view
    const baseUser = server.db.getRow('users', 'usr-3')!.d;
    const credHash = server.db.getCredentials('usr-3')!.passwordHash;
    server.db.writeRow('roles', 'role-no-news', {
      id: 'role-no-news', roleCode: 'NO_NEWS', nameAr: 'بدون أخبار', nameEn: 'No News',
      permissions: ['tasks.view', 'cards.view'],
    }, 0, null);
    server.db.writeRow('users', 'usr-no-news', {
      ...baseUser, id: 'usr-no-news', email: 'nonews@example.test', role: 'JOURNALIST', customRoleId: 'role-no-news',
    }, 52, null);
    server.db.setPassword('usr-no-news', 'nonews@example.test', credHash, false);

    const noNewsAgent = await loginAgent(server.app, 'nonews@example.test', DEMO_PASSWORD);
    const boot = await noNewsAgent.get('/api/v1/data');
    expect((boot.body.collections.comments || []).some((r: { id: string }) => r.id === 'cmt-news-1')).toBe(false);

    const postMissing = await noNewsAgent.post('/api/v1/data/sync').set(H).send({
      ops: [{ c: 'comments', op: 'upsert', id: 'cmt-news-forged', d: { id: 'cmt-news-forged', target: { kind: 'news', id: 'nws-secret-1', title: 'x' }, text: 'محاولة', mentions: [] } }],
    });
    expect(postMissing.body.results[0].ok).toBe(false);

    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const postGhost = await editor.post('/api/v1/data/sync').set(H).send({
      ops: [{ c: 'comments', op: 'upsert', id: 'cmt-ghost-news', d: { id: 'cmt-ghost-news', target: { kind: 'news', id: 'nonexistent', title: 'ghost' }, text: 'محاولة', mentions: [] } }],
    });
    expect(postGhost.body.results[0].ok).toBe(false);
  });

  it('S-6: restricts /api/v1/storage/status and redacts sensitive fields from non-admin users', async () => {
    const server = await fixture();
    const baseUser = server.db.getRow('users', 'usr-3')!.d;
    const credHash = server.db.getCredentials('usr-3')!.passwordHash;
    server.db.writeRow('users', 'usr-support-s6', {
      ...baseUser, id: 'usr-support-s6', email: 'support-s6@example.test', role: 'SUPPORT_SERVICES',
    }, 53, null);
    server.db.setPassword('usr-support-s6', 'support-s6@example.test', credHash, false);
    const supportAgent = await loginAgent(server.app, 'support-s6@example.test', DEMO_PASSWORD);
    expect((await supportAgent.get('/api/v1/storage/status')).status).toBe(403);

    server.db.setMeta('storage.bridge.tokenHash', 'a'.repeat(64));
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const editorRes = await editor.get('/api/v1/storage/status');
    expect(editorRes.status).toBe(200);
    expect(editorRes.body.data.share.hasBridgeToken).toBe(false);
    expect(editorRes.body.data.share.bridgeVersion).toBeUndefined();

    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const adminRes = await admin.get('/api/v1/storage/status');
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.data.share.hasBridgeToken).toBe(true);
  });

  it('S-7: terminates active SSE stream immediately when admin revokes user sessions', async () => {
    const server = await fixture();
    const live = await listen(server.app);
    try {
      const loginRes = await fetch(`${live.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-NRCS-Client': 'web' },
        body: JSON.stringify({ email: 'journalist@akhbar.tv', password: DEMO_PASSWORD }),
      });
      expect(loginRes.status).toBe(200);
      const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
      expect(cookie).toBeTruthy();

      const sse = await fetch(`${live.baseUrl}/api/v1/data/stream`, { headers: { Cookie: cookie } });
      expect(sse.status).toBe(200);
      const reader = sse.body!.getReader();
      const dec = new TextDecoder();
      let buf = '';

      // Read initial rev event
      const first = await reader.read();
      buf += dec.decode(first.value, { stream: true });
      expect(buf).toContain('event: rev');

      const admin = await loginAgent(server.app, 'admin@akhbar.tv');
      const revRes = await admin.post('/api/v1/admin/sessions/revoke').set(H).send({ userId: 'usr-3' });
      expect(revRes.status).toBe(200);

      // Stream must emit session-ended and close
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buf += dec.decode(chunk.value, { stream: true });
        if (buf.includes('event: session-ended')) break;
      }
      expect(buf).toContain('event: session-ended');
    } finally {
      await live.close();
    }
  });

  it('S-8: rejects SVG/HTML/XML payloads disguised under permitted MIME types on media and work uploads', async () => {
    const server = await fixture();
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');

    const mediaSvg = await editor
      .post('/api/v1/media/upload')
      .set(H)
      .set('Content-Type', 'image/png')
      .set('X-File-Name', 'avatar.png')
      .send('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(mediaSvg.status).toBe(415);

    const workHtml = await editor
      .post('/api/v1/work/upload')
      .set(H)
      .set('Content-Type', 'image/jpeg')
      .set('X-File-Name', 'photo.jpg')
      .send('  <!DOCTYPE html><html><script>alert(1)</script></html>');
    expect(workHtml.status).toBe(415);
  });

  it('S-9: rate limits repeated public intake /info probes', async () => {
    const server = await fixture();
    let hit429 = false;
    for (let i = 0; i < 65; i++) {
      const res = await request(server.app).post('/api/v1/external-intake/info').set(H).send({ token: 'invalid-token' });
      if (res.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  });

  it('Q-3 & Q-7: saved chat unknown cursor returns empty array and malformed x-fetch-error header does not crash', async () => {
    const server = await fixture();
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');

    // Q-3
    server.db.writeRow('workspacePrefs', 'usr-2', {
      id: 'usr-2', ownerId: 'usr-2', chatInbox: { saved: ['msg-1'] },
    }, 0, null);
    server.db.writeRow('messages', 'msg-1', {
      id: 'msg-1', senderId: 'usr-2', channel: 'general', text: 'رسالة محفوظة', timestamp: new Date().toISOString(),
    }, 0, null);
    const badCursor = await editor.get('/api/v1/chat/saved').query({ beforeId: 'msg-does-not-exist' });
    expect(badCursor.status).toBe(200);
    expect(badCursor.body.messages).toEqual([]);

    // Q-7
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const tokenRes = await admin.post('/api/v1/storage/bridge/token').set(H).send({});
    const bridgeToken = tokenRes.body.data.token as string;
    server.db.insertUpload({
      id: 'upl-q7', storedName: 'q7.mp4', originalName: 'q7.mp4',
      mimeType: 'video/mp4', sizeBytes: 128, uploadedBy: 'usr-1', scope: 'media', createdAt: new Date().toISOString(),
    });
    const fetchRes = await request(server.app)
      .put('/api/v1/bridge/fetches/upl-q7')
      .set(H)
      .set('Authorization', `Bearer ${bridgeToken}`)
      .set('x-fetch-error', '%E0%A4%A')
      .send();
    expect(fetchRes.status).toBe(200);
    expect(fetchRes.body.success).toBe(true);
  });

  it('J7: WORK_EXECUTOR preset excludes messages, blocks chat HTTP access, and scopes requests to own/addressed', async () => {
    const server = await fixture();
    const execPreset = WORK_ONLY_ROLE_PRESETS.find((r) => r.id === 'WORK_EXECUTOR')!;
    expect(execPreset.screens).not.toContain('messages');

    server.db.writeRow('roles', 'role-work-exec', {
      id: 'role-work-exec', roleCode: 'WORK_EXECUTOR', nameAr: execPreset.nameAr, nameEn: execPreset.nameEn,
      permissions: execPreset.permissions, screens: execPreset.screens,
    }, 0, null);
    const baseUser = server.db.getRow('users', 'usr-3')!.d;
    const credHash = server.db.getCredentials('usr-3')!.passwordHash;
    server.db.writeRow('users', 'usr-exec-j7', {
      ...baseUser, id: 'usr-exec-j7', email: 'exec-j7@example.test', role: 'JOURNALIST',
      customRoleId: 'role-work-exec', departmentId: 'montage',
    }, 54, null);
    server.db.setPassword('usr-exec-j7', 'exec-j7@example.test', credHash, false);

    // Unrelated department request vs own request
    server.db.writeRow('requests', 'req-other-j7', {
      id: 'req-other-j7', type: 'MONTAGE', departmentId: 'montage', title: 'طلب زميل غير موجه لي',
      status: 'OPEN', requesterId: 'usr-2', requesterName: 'editor', createdAt: new Date().toISOString(),
    }, 0, null);
    server.db.writeRow('requests', 'req-direct-j7', {
      id: 'req-direct-j7', type: 'MONTAGE', departmentId: 'montage', title: 'طلب موجه لي شخصياً',
      status: 'OPEN', requesterId: 'usr-2', requesterName: 'editor', addressedToId: 'usr-exec-j7', createdAt: new Date().toISOString(),
    }, 0, null);

    const exec = await loginAgent(server.app, 'exec-j7@example.test', DEMO_PASSWORD);
    expect((await exec.get('/api/v1/chat/history').query({ channel: 'general' })).status).toBe(403);

    const boot = await exec.get('/api/v1/data');
    const visibleIds = (boot.body.collections.requests || []).map((r: { id: string }) => r.id);
    expect(visibleIds).toContain('req-direct-j7');
    expect(visibleIds).not.toContain('req-other-j7');

    // Can create own request
    const created = await exec.post('/api/v1/data/sync').set(H).send({
      ops: [{
        c: 'requests', op: 'upsert', id: 'req-own-j7',
        d: { id: 'req-own-j7', type: 'MONTAGE', departmentId: 'montage', title: 'طلب مونتاج خاص بي', status: 'OPEN', requesterId: 'usr-exec-j7' },
      }],
    });
    expect(created.body.results[0].ok).toBe(true);
  });
});
