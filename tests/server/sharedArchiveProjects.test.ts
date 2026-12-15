import { generateKeyPairSync, verify } from 'node:crypto';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { createTestServer, listen, loginAgent } from '../helpers';

const base = '/api/v1/media-archive';
const browser = { 'X-NRCS-Client': 'web' };
const project = { id: '6ce714d1-c499-4288-ab07-0bf00d106654', title: 'تقرير المساء', description: '' };
const edit = { revision: 'v1', title: 'تقرير المساء المعدّل', description: '', clips: [] };

// Only the archive is a fixture. Sessions, station policies, RBAC, request signing and
// the code that forwards timeline operations all run through the actual Madar app.
async function setup() {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const archive = express();
  const calls: string[] = [];
  const grants = new Map([['usr-2', 'writer'], ['usr-3', 'reader']]);
  let existing = false;
  let current = { ...project, revision: 'v1', clips: [] };
  let pending: (() => void) | undefined;
  archive.use(express.json());
  archive.use('/internal/v1/archive', (req, res, next) => {
    const [header, payload, signature] = (req.get('Authorization') ?? '').replace(/^Bearer /, '').split('.');
    if (!signature || !verify('RSA-SHA256', Buffer.from(header + '.' + payload), keys.publicKey, Buffer.from(signature, 'base64url'))) {
      return res.status(401).end();
    }
    const { sub } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    calls.push(sub + ' ' + req.method + ' ' + req.path);
    const grant = grants.get(sub);
    if (!grant || (grant !== 'writer' && req.method !== 'GET')) {
      return res.status(403).json({ code: 'ARCHIVE_FORBIDDEN', detail: 'private upstream diagnostics' });
    }
    res.locals.editable = grant === 'writer';
    const during = pending;
    pending = undefined;
    during?.();
    next();
  });
  const root = '/internal/v1/archive/projects';
  archive.get(root, (_req, res) => res.json({ items: existing ? [project] : [] }));
  archive.post(root, (req, res) => {
    existing = true;
    return res.status(201).json(req.body);
  });
  archive.get(root + '/' + project.id, (_req, res) => res.json({ ...current, editable: res.locals.editable }));
  archive.put(root + '/' + project.id, (req, res) => {
    if (current.revision !== req.body.revision) return res.status(409).end();
    current = { ...current, ...req.body, revision: 'v2' };
    return res.json({ ...current, editable: true });
  });
  const remote = await listen(archive);
  vi.stubEnv('MEDIADB_INTERNAL_BASE_URL', remote.baseUrl);
  vi.stubEnv('MEDIADB_ARCHIVE_PRIVATE_KEY', keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
  const server = await createTestServer();
  const { db, app } = server;
  const configure = (id: string, delta: object) => {
    const member = db.getRow('users', id)!;
    db.writeRow('users', id, { ...member.d, ...delta }, member.p, null);
    return member.d.email;
  };
  const policy = (excludeBeirut = false) => {
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d,
      stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] }],
      moduleAccess: { media: { mode: 'everyone', scopes: excludeBeirut ? [{ stationId: 'beirut', mode: 'disabled' }] : [] } },
    }, settings.p, null);
  };
  policy();
  const writer = await loginAgent(app, configure('usr-2', { stationId: 'gaza', customPermissions: ['media.view'] }));
  const reader = await loginAgent(app, configure('usr-3', { stationId: 'beirut', customPermissions: ['media.view'] }));
  const binding = (await writer.get(base + '/project-workspace').expect(200)).body.binding;
  const list = base + '/projects?binding=' + binding;
  const timeline = base + '/projects/' + project.id + '?binding=' + binding;
  return { calls, grants, writer, reader, list, timeline, policy, configure,
    projectAudits: () => db.listCollection('auditLogs').filter(({ d }) => d.targetId === project.id)
      .map(({ d }) => [d.userId, d.actionType]).sort(),
    duringReply(fn: () => void) { pending = fn; },
    async close() {
      server.close();
      vi.unstubAllEnvs();
      await remote.close();
    } };
}

it('applies distinct signed project grants, current station access and revision checks on every request', async () => {
  const fixture = await setup();
  const { calls, grants, writer, reader, list, timeline, policy, configure } = fixture;
  try {
    await writer.post(list).set(browser).send(project).expect(201, project);
    await reader.get(list).expect(200, { items: [project] });
    expect((await reader.get(timeline).expect(200)).body.editable).toBe(false);
    await reader.post(list).set(browser).send(project).expect(403, { code: 'ARCHIVE_FORBIDDEN' });
    await reader.put(timeline).set(browser).send(edit).expect(403, { code: 'ARCHIVE_FORBIDDEN' });
    expect(calls).toEqual(['usr-2 POST /projects', 'usr-3 GET /projects', 'usr-3 GET /projects/' + project.id,
      'usr-3 POST /projects', 'usr-3 PUT /projects/' + project.id]);
    await writer.put(timeline).set(browser).send(edit).expect(200, { ...edit, id: project.id, revision: 'v2', editable: true });
    await writer.put(timeline).set(browser).send(edit).expect(409, { code: 'PROJECT_VERSION_CONFLICT' });
    grants.set('usr-2', 'reader');
    await writer.put(timeline).set(browser).send({ ...edit, revision: 'v2' }).expect(403);
    const count = calls.length;
    policy(true);
    await reader.get(list).expect(403);
    await reader.get(timeline).expect(403);
    await reader.post(list).set(browser).send(project).expect(403);
    await reader.put(timeline).set(browser).send(edit).expect(403);
    configure('usr-2', { customPermissions: ['!media.view'] });
    await writer.get(timeline).expect(403);
    await writer.put(timeline).set(browser).send(edit).expect(403);
    expect(calls).toHaveLength(count);
    policy();
    grants.delete('usr-3');
    await reader.get(list).expect(403, { code: 'ARCHIVE_FORBIDDEN' });
    expect(fixture.projectAudits()).toEqual([['usr-2', 'ARCHIVE_PROJECT_CREATED'], ['usr-2', 'ARCHIVE_PROJECT_UPDATED']]);
  } finally { await fixture.close(); }
});

it('withholds project data if the station or permissions change while waiting for the archive', async () => {
  const fixture = await setup();
  const { writer, reader, list, timeline, duringReply, policy, configure } = fixture;
  try {
    const revoke = () => configure('usr-2', { customPermissions: ['!media.view'] });
    duringReply(revoke);
    await writer.post(list).set(browser).send(project).expect(403, { code: 'PROJECT_ACCESS_CHANGED' });
    configure('usr-2', { customPermissions: ['media.view'] });
    duringReply(() => policy(true));
    await reader.get(list).expect(403, { code: 'ARCHIVE_FORBIDDEN' });
    policy();
    duringReply(() => configure('usr-3', { stationId: 'gaza' }));
    await reader.get(timeline).expect(403, { code: 'ARCHIVE_FORBIDDEN' });
    duringReply(revoke);
    await writer.put(timeline).set(browser).send(edit).expect(403, { code: 'PROJECT_ACCESS_CHANGED' });
    expect(fixture.projectAudits()).toEqual([['usr-2', 'ARCHIVE_PROJECT_CREATED'], ['usr-2', 'ARCHIVE_PROJECT_UPDATED']]);
  } finally { await fixture.close(); }
});
