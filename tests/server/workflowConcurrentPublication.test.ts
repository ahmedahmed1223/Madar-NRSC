import type request from 'supertest';
import { expect, it } from 'vitest';
import { cardFromTemplate } from '../../src/shared/workflowTemplates';
import { createTestServer, loginAgent } from '../helpers';

it('T07 keeps a started assignment pinned when another editor publishes, rejects stale writes and explains a cycle', async () => {
  const { app, db, close } = await createTestServer();
  try {
    for (const id of ['usr-2', 'usr-6']) {
      const user = db.getRow('users', id)!;
      db.writeRow('users', id, { ...user.d, role: 'EDITOR', workflowRoles: { news: 'MANAGER' } }, user.p, null);
    }
    const first = await loginAgent(app, 'editor@akhbar.tv');
    const second = await loginAgent(app, 'reporter@akhbar.tv');
    const save = async (agent: request.Agent, c: string, d: { id: string }, baseV?: number) =>
      (await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
        .send({ ops: [{ c, id: d.id, op: 'upsert', d, baseV }] }).expect(200)).body.results[0];
    const id = 'concurrent-publication';
    const open = async (agent: request.Agent) => {
      const { body } = await agent.get('/api/v1/data').expect(200);
      return body.collections.workflowTemplates.find((item: { id: string }) => item.id === id);
    };
    const step = (key: string, title: string, previous?: string) => ({
      id: key, title, type: 'edit', complexity: 1, rule: { kind: 'ASK' },
      dependencies: previous ? [{ stepId: previous, threshold: 'DONE' }] : [],
    });
    const template = {
      id, name: 'التغطية الأولى', kind: 'NEWS', track: 'news', drafting: true, priority: 'NORMAL',
      steps: [step('write', 'صياغة'), step('check', 'تدقيق', 'write')], publishRequested: true,
    };
    const published = await save(first, 'workflowTemplates', template);
    expect(published.ok, published.message).toBe(true);
    const card = cardFromTemplate(published.row.d, {
      title: 'تغطية جارية', ownerId: 'usr-2', picks: { write: 'usr-2' },
    }, [], { cardId: 'active-concurrent-assignment' });
    const created = await save(first, 'productionCards', card);
    expect(created.ok, created.message).toBe(true);
    const active = { ...created.row.d, steps: [
      { ...created.row.d.steps[0], status: 'IN_PROGRESS' }, created.row.d.steps[1],
    ] };
    const started = await save(first, 'productionCards', active, created.row.v);
    expect(started.ok, started.message).toBe(true);
    const pinned = db.getRow('productionCards', card.id)!;
    expect(pinned.d).toMatchObject({ templateId: id, templateVersion: 1, status: 'OPEN',
      steps: [{ title: 'صياغة', status: 'IN_PROGRESS' }, { title: 'تدقيق', status: 'TODO' }] });

    const [a, b] = await Promise.all([open(first), open(second)]);
    expect(a.d.published.version).toBe(1);
    expect(b).toEqual(a);
    const update = { ...a.d, name: 'التغطية الثانية', publishRequested: true,
      steps: [...a.d.steps, step('review', 'مراجعة نهائية', 'check')] };
    const result = await save(first, 'workflowTemplates', update, a.v);
    expect(result.ok, result.message).toBe(true);
    const latest = await open(second);
    expect(latest.d.published).toMatchObject({ version: 2, byId: 'usr-2', name: 'التغطية الثانية' });
    expect(latest.d.published.steps).toHaveLength(3);
    expect(db.getRow('productionCards', card.id)).toEqual(pinned);

    for (const publishRequested of [false, true]) {
      const stale = { ...b.d, name: 'محاولة من نسخة سابقة', publishRequested };
      expect(await save(second, 'workflowTemplates', stale, b.v)).toMatchObject({ ok: false, code: 'CONFLICT' });
    }
    const invalid = { ...latest.d, publishRequested: true,
      steps: [step('write', 'صياغة', 'review'), ...latest.d.steps.slice(1)] };
    expect(await save(second, 'workflowTemplates', invalid, latest.v))
      .toMatchObject({ ok: false, message: expect.stringContaining('حلقة') });
    expect(await open(first)).toEqual(latest);
    const history = await second.get('/api/v1/workflow-templates/' + id + '/publications').expect(200);
    expect(history.body.data.map((item: { version: number }) => item.version)).toEqual([2, 1]);
    expect(db.getRow('productionCards', card.id)).toEqual(pinned);
  } finally {
    close();
  }
});
