import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { assignmentTemplate } from '../../src/shared/workflowPublication';
import { cardFromTemplate } from '../../src/shared/workflowTemplates';

it('does not rewrite the meaning of a legacy publication while a v1 assignment is active', async () => {
  const { app, db, close } = await createTestServer();
  try {
    const employee = db.getRow('users', 'usr-2')!;
    db.writeRow('users', employee.id, { ...employee.d, workflowRoles: { news: 'MANAGER' } }, employee.p, null);
    const supervisor = await loginAgent(app, employee.d.email);
    const write = async (collection: string, id: string, d: object, baseV?: number) =>
      (await supervisor.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{ c: collection, id, op: 'upsert', d, baseV }] }).expect(200)).body.results[0];
    const id = 'legacy-immutable-template';
    const old = { id, name: 'اسم الإصدار الأول', kind: 'NEWS', track: 'news', priority: 'NORMAL',
      steps: [{ id: 'first', title: 'مسار سابق', type: 'edit', complexity: 1, rule: { kind: 'ASK' } }] };
    const created = await write('workflowTemplates', id, old);
    expect(created.ok).toBe(true);
    const reordered = old.steps.map(step => Object.fromEntries(Object.entries(step).reverse()));
    const archive = await write('workflowTemplates', id, { ...old, archived: true, steps: reordered }, created.row.v);
    expect(archive.ok).toBe(true);
    expect(archive.row.d.drafting).toBeUndefined();
    const restored = await write('workflowTemplates', id, { ...old, archived: false }, archive.row.v);
    expect(restored.ok).toBe(true);
    expect(restored.row.d.drafting).toBeUndefined();
    const assignment = cardFromTemplate(restored.row.d, { title: 'تكليف جارٍ', ownerId: employee.id }, [], { cardId: 'legacy-v1-card' });
    expect((await write('productionCards', assignment.id, assignment)).ok).toBe(true);
    const pinned = db.getRow('productionCards', assignment.id)!;
    const edit = await write('workflowTemplates', id, { ...old, name: 'مسودة من واجهة قديمة' }, restored.row.v);
    expect(edit.ok).toBe(true);
    expect(edit.row.d).toMatchObject({ drafting: true, name: 'مسودة من واجهة قديمة', published: { name: old.name, version: 1 } });
    expect(assignmentTemplate(edit.row.d)?.name).toBe(old.name);
    const second = { ...old, drafting: false, name: 'المسودة الثانية', steps: [{ ...old.steps[0], title: 'تعديل المسار' }] };
    const draft = await write('workflowTemplates', id, second, edit.row.v);
    expect(draft.ok).toBe(true);
    expect(draft.row.d).toMatchObject({ drafting: true, name: second.name, published: { name: old.name, version: 1, steps: old.steps } });
    const history = () => supervisor.get('/api/v1/workflow-templates/' + id + '/publications').expect(200);
    expect((await history()).body.data.map((version: { version: number; name: string }) => [version.version, version.name])).toEqual([[1, old.name]]);
    expect(db.getRow('productionCards', assignment.id)).toEqual(pinned);

    const next = await write('workflowTemplates', id, { ...second, publishRequested: true }, draft.row.v);
    expect(next.ok).toBe(true);
    expect((await history()).body.data.map((version: { version: number; name: string }) => [version.version, version.name])).toEqual([[2, second.name], [1, old.name]]);
    expect(db.getRow('productionCards', assignment.id)).toEqual(pinned);
    for (const version of [undefined, 1]) {
      const stale = { ...assignment, id: 'stale-legacy-assignment', templateVersion: version };
      expect((await write('productionCards', stale.id, stale)).ok).toBe(false);
    }
    const latest = cardFromTemplate(assignmentTemplate(next.row.d)!, { title: 'تكليف جديد', ownerId: employee.id }, [], { cardId: 'modern-v2-card' });
    expect(latest.templateVersion).toBe(2);
    expect(latest.steps[0].title).toBe('تعديل المسار');
    expect((await write('productionCards', latest.id, latest)).ok).toBe(true);
  } finally { close(); }
});
