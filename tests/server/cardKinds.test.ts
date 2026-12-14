import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

it('uses configured news types for templates and assignments and keeps archived assignments editable', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const save = async (c: string, id: string, d: object, baseV?: number) => {
      const { body } = await admin.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
        .send({ ops: [{ c, id, op: 'upsert', d, baseV }] }).expect(200);
      return body.results[0];
    };
    const type = { id: 'field-report', name: 'تغطية ميدانية', track: 'news' };
    const settings = server.db.getRow('settings', 'singleton')!;
    const update = await save('settings', settings.id, { ...settings.d, cardKinds: [type] }, settings.v);
    expect(update.ok).toBe(true);
    const template = { id: 'custom-type-template', name: 'تغطية', kind: type.id, track: 'news', priority: 'NORMAL',
      drafting: true, publishRequested: true, steps: [{ id: 'one', type: 'edit', complexity: 1, rule: { kind: 'ASK' } }] };
    const published = await save('workflowTemplates', template.id, template);
    expect(published.row?.d?.published?.kind).toBe(type.id);
    const card = { id: 'custom-type-card', title: 'من الميدان', priority: 'NORMAL', kind: type.id, status: 'OPEN',
      templateId: template.id, templateVersion: 1, steps: [{ id: 'one', type: 'edit', status: 'TODO', complexity: 1 }] };
    const created = await save('productionCards', card.id, card);
    expect(created.ok).toBe(true);
    const removed = await save('settings', settings.id, { ...update.row.d, cardKinds: [] }, update.row.v);
    expect(removed.ok).toBe(false);
    const archived = await save('settings', settings.id, { ...update.row.d, cardKinds: [{ ...type, archived: true }] }, update.row.v);
    expect(archived.ok).toBe(true);
    const edited = await save('productionCards', card.id, { ...created.row.d, title: 'تغطية محدّثة' }, created.row.v);
    expect(edited.ok).toBe(true);
    const fresh = await save('productionCards', 'new-card', { ...card, id: 'new-card' });
    expect(fresh.message).toContain('مؤرشف');
    const republished = await save('workflowTemplates', template.id, { ...published.row.d, publishRequested: true }, published.row.v);
    expect(republished.message).toContain('مؤرشف');
    const restored = await save('settings', settings.id, { ...archived.row.d, cardKinds: [{ ...type, name: 'متابعة ميدانية' }] }, archived.row.v);
    expect(restored.ok).toBe(true);
    expect((await save('productionCards', 'new-card', { ...card, id: 'new-card' })).ok).toBe(true);
  } finally { server.close(); }
});
