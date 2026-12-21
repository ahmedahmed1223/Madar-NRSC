import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

// Exercise the production session, proxy and HTTPS header construction. Stop at the socket boundary.
const wire = vi.hoisted(() => vi.fn());
vi.mock('node:https', async load => ({ ...(await load<typeof import('node:https')>()), request: wire }));

const base = '/api/v1/cg/gaza';
const token = 'a'.repeat(64);
const untrusted = {
  'X-NRCS-Client': 'web', 'X-Newsroom-Operator-Name': 'forged', 'X-Newsroom-Subject': 'madar:forged',
  'X-Command-Expires-At': '1', Authorization: 'Bearer forged',
};
const routePrefix = '/api/integrations/newsroom/v1';

async function fixture() {
  const server = await createTestServer();
  const { db, app } = server;
  const user = db.getRow('users', 'usr-2')!;
  db.writeRow('users', user.id, { ...user.d, stationId: 'gaza', fullName: 'سلمى حمد',
    customPermissions: ['cg.view', 'cg.edit', 'cg.air', 'cg.capture'] }, user.p, null);
  const admin = await loginAgent(app, 'admin@akhbar.tv');
  const client = await loginAgent(app, user.d.email);
  const configure = (identityMode: 'linked' | 'service') => admin.put(base + '/settings').set('X-NRCS-Client', 'web')
    .send({ url: 'https://bridge.example.net', token, allowAir: true, modules: ['urgent', 'bulletins', 'ticker'],
      identityMode, captureEnabled: true }).expect(200);
  await configure('linked');
  const requests: { url: URL; method: string; headers: Record<string, string>; body?: Buffer }[] = [];
  wire.mockReset().mockImplementation((url: URL, options, respond) => Object.assign(new EventEmitter(), {
    end(body?: Buffer) {
      requests.push({ url, method: options.method, headers: options.headers, body });
      const payload = JSON.stringify({ accepted: true, subject: 'madar:usr-2', id: 'b'.repeat(32) });
      respond(Object.assign(Readable.from([Buffer.from(payload)]), { statusCode: 200, headers: { 'content-type': 'application/json' } }));
    },
  }));
  return { ...server, requests, configure, client, admin };
}

it('derives identity from the current session and strips client attribution without deleting template fields', async () => {
  const f = await fixture();
  try {
    const route = '/urgent/layers/7/text';
    const command = { action: 'apply', values: { actor: 'المذيع', subject: 'عنوان' }, review: 'synthetic-review' };
    await f.client.post(base + route + '?actor=forged&subject=forged').set(untrusted)
      .send({ ...command, actor: 'forged', Subject: 'forged', operatorDisplayName: 'forged',
        integrationOperatorName: 'forged', integrationExpiresAt: 1 }).expect(200);
    const [request] = f.requests;
    expect(request.url.search).toBe('');
    expect(JSON.parse(request.body!.toString())).toEqual(command);
    expect(request.headers['X-Newsroom-Subject']).toBe('madar:usr-2');
    expect(request.headers['X-Newsroom-Operator-Name']).toBe(Buffer.from('سلمى حمد · مدار').toString('base64url'));
    await f.configure('service');
    await f.client.post(base + '/urgent/manual').set(untrusted).send({ action: 'hide', review: 'test' }).expect(200);
    await f.admin.post(base + '/urgent/manual').set(untrusted).send({ action: 'show', itemId: 'test' }).expect(200);
    const [, hide, show] = f.requests;
    for (const request of [hide, show]) expect(request.headers).not.toHaveProperty('X-Newsroom-Subject');
    expect(hide.headers['X-Newsroom-Operator-Name']).toBe(request.headers['X-Newsroom-Operator-Name']);
    expect(show.headers['X-Newsroom-Operator-Name']).toBe(Buffer.from('أحمد المنصوري · مدار').toString('base64url'));
  } finally { f.close(); }
});

it('attributes every direct air command including both urgent take-down paths, timing, cycles, bulletins and ticker', async () => {
  const f = await fixture();
  try {
    const groups: [string, string, object?][] = [
      ['/urgent/manual', 'show hide rehearse'],
      ['/urgent/layers/7/removal', 'apply', { operation: 'hide' }],
      ['/urgent/layers/7/removal', 'apply', { operation: 'exit' }],
      ['/urgent/layers/7/text', 'apply', { values: { title: 'اختبار' } }],
      ['/urgent/layers/7/exit-timer', 'applyExit'],
      ['/urgent/playback', 'start start-selected pause resume skip stop'],
      ['/urgent/timing', 'save'],
      ['/bulletins/playback', 'start stop'],
      ['/bulletins/schedule', 'add cancel'],
      ['/bulletins/management/confirm', ''],
      ['/bulletins/after-urgent/confirm', ''],
      ['/ticker', 'publish append replace schedule unschedule'],
      ['/ticker/backups', 'restore'],
      ['/ticker/sheet', 'apply', { target: 'air' }],
    ];
    for (const [route, actions, extras] of groups) for (const action of actions.split(' ')) {
      const before = Date.now();
      await f.client.post(base + route).set(untrusted).send({ ...(action && { action }), review: 'test', ...extras }).expect(200);
      const { headers, url, method } = f.requests.at(-1)!;
      expect(method).toBe('POST');
      expect(url.pathname).toBe(routePrefix + route);
      expect(headers.Authorization).toBe('Bearer ' + token);
      expect(headers['X-Newsroom-Subject']).toBe('madar:usr-2');
      expect(headers['X-Newsroom-Operator-Name']).toBe(Buffer.from('سلمى حمد · مدار').toString('base64url'));
      expect(Number(headers['X-Command-Expires-At'])).toBeGreaterThanOrEqual(before + 10_000);
      expect(Number(headers['X-Command-Expires-At'])).toBeLessThanOrEqual(Date.now() + 10_000);
    }
  } finally { f.close(); }
});

it('keeps linked identity separate from air attribution for reads, previews, edits, uploads and capture', async () => {
  const f = await fixture();
  try {
    await f.client.get(base + '/identity').set(untrusted).expect(200);
    await f.client.get(base + '/urgent/on-air').set(untrusted).expect(200);
    const edits: [string, string, object?][] = [
      ['/urgent', 'add insert update remove up down timing'],
      ['/urgent/manual', 'options preview rehearse-preview'],
      ['/urgent/playback', 'preview preview-selected'],
      ['/urgent/layers/7/removal', 'preview', { operation: 'hide' }],
      ['/urgent/layers/7/text', 'inspect preview', { values: { title: 'اختبار' } }],
      ['/urgent/layers/7/exit-timer', 'inspectExit previewExit'],
      ['/bulletins/editor', 'create copy rename design timing add insert update remove up down skip'],
      ['/bulletins/paste', 'preview commit'],
      ['/bulletins/playback', 'review'],
      ['/bulletins/management/review', ''],
      ['/bulletins/after-urgent/review', ''],
      ['/bulletins/scene-images', ''],
      ['/ticker', 'start start_shared add insert update remove move up down discard clear pause resume share handover review_conflict preview_paste apply_paste request_lock approve_lock deny_lock force_release'],
      ['/ticker/sets', 'save replace load delete'],
      ['/ticker/sheet', 'preview apply', { target: 'draft' }],
      ['/ticker/sheet', 'preview', { target: 'air' }],
      ['/ticker/backups', 'preview'],
      ['/output/captures', ''],
    ];
    for (const [route, actions, extras] of edits) for (const action of actions.split(' ')) {
      await f.client.post(base + route).set(untrusted).send({ ...(action && { action }), ...extras }).expect(200);
    }
    for (const route of ['/bulletins/photo', '/bulletins/photo-row', '/bulletins/photo-row/insert', '/ticker/txt']) {
      const bytes = Buffer.from('fixture');
      await f.client.post(base + route).set(untrusted).type('application/octet-stream').send(bytes).expect(200);
      expect(f.requests.at(-1)?.body).toEqual(bytes);
    }
    for (const { headers } of f.requests) {
      expect(headers['X-Newsroom-Subject']).toBe('madar:usr-2');
      expect(headers).not.toHaveProperty('X-Newsroom-Operator-Name');
      expect(headers).not.toHaveProperty('X-Command-Expires-At');
    }
  } finally { f.close(); }
});
