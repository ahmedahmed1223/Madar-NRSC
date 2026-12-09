import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

it('lets an authorized supervisor archive an unchanged pre-fix cyclic draft without letting it re-enter use', async () => {
  const { app, db, close } = await createTestServer();
  try {
    const editor = db.getRow('users', 'usr-2')!;
    db.writeRow('users', editor.id, { ...editor.d, workflowRoles: { news: 'MANAGER' } }, editor.p, null);
    const supervisor = await loginAgent(app, editor.d.email);
    const id = 'old-mixed-cycle';
    const legacy = { id, name: 'مسودة قديمة بتبعية دورية', kind: 'NEWS', track: 'news', drafting: true, priority: 'NORMAL',
      steps: [
        { id: 'a', type: 'edit', complexity: 1, rule: { kind: 'ASK' }, dependencies: [{ stepId: 'b', threshold: 'DONE' }] },
        { id: 'b', type: 'edit', complexity: 1, rule: { kind: 'ASK' } },
        { id: 'c', type: 'edit', complexity: 1, rule: { kind: 'ASK' }, dependencies: [] },
      ],
    };
    const stored = db.writeRow('workflowTemplates', id, legacy, 0, editor.id);
    const write = async (d: object, baseV: number) =>
      (await supervisor.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{ c: 'workflowTemplates', id, op: 'upsert', d, baseV }] }).expect(200)).body.results[0];
    const altered = await write({ ...legacy, archived: true, name: 'تغيير ليس أرشفة فقط' }, stored.v);
    expect(altered).toMatchObject({ ok: false, message: expect.stringContaining('حلقة') });
    // A PostgreSQL JSONB round trip may reorder nested object keys, but never array positions.
    const reordered = legacy.steps.map(step => Object.fromEntries(Object.entries(step).reverse()));
    const replacement = await write({ ...legacy, archived: true, steps: [reordered[0], reordered[2], reordered[1]] }, stored.v);
    expect(replacement.ok).toBe(false);
    const archive = await write({ ...legacy, archived: true, steps: reordered }, stored.v);
    expect(archive.ok, archive.message).toBe(true);
    expect(archive.row.d).toMatchObject({ archived: true, name: legacy.name, steps: legacy.steps });
    expect(archive.row.d.published).toBeUndefined();
    expect((await write({ ...archive.row.d, archived: false }, archive.row.v)).ok).toBe(false);
    expect((await write({ ...archive.row.d, archived: true, publishRequested: true }, archive.row.v)).ok).toBe(false);
    expect(db.getRow('workflowTemplates', id)?.d.archived).toBe(true);
  } finally { close(); }
});
