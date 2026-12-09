import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { cardFromTemplate } from '../../src/shared/workflowTemplates';

it('blocks a cyclic template save and publication, while preserving explicit parallelism, prior drafts, and active assignments', async () => {
  const { app, db, close } = await createTestServer();
  try {
    const supervisor = await loginAgent(app, 'editor@akhbar.tv');
    const member = db.getRow('users', 'usr-2')!;
    db.writeRow('users', member.id, { ...member.d, workflowRoles: { news: 'MANAGER' } }, member.p, null);
    const write = async (collection: string, id: string, d: object, baseV?: number) =>
      (await supervisor.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{ c: collection, id, op: 'upsert', d, baseV }] }).expect(200)).body.results[0];
    const step = (id: string) => ({ id, type: 'edit', complexity: 1, rule: { kind: 'ASK' } });
    const base = { id: 'mixed-cycle-template', name: 'قالب متوازٍ ثم متتابع', kind: 'NEWS', track: 'news', drafting: true, priority: 'NORMAL' };
    const cyclic = { ...base, steps: [{ ...step('start'), dependencies: [{ stepId: 'finish', threshold: 'DONE' }] }, step('finish')] };
    const explicitCycle = { ...cyclic, steps: [cyclic.steps[0], { ...step('finish'), dependencies: [{ stepId: 'start', threshold: 'PARTIAL' }] }] };
    expect((await write('workflowTemplates', base.id, explicitCycle)).message).toContain('حلقة');
    expect(await write('workflowTemplates', base.id, cyclic)).toMatchObject({ ok: false, message: expect.stringContaining('حلقة') });
    expect(db.getRow('workflowTemplates', base.id)).toBeFalsy();

    const acyclic = { ...base, steps: [{ ...step('check'), dependencies: [] }, { ...step('capture'), dependencies: [] },
      { ...step('finish'), dependencies: [{ stepId: 'check', threshold: 'DONE' }, { stepId: 'capture', threshold: 'PARTIAL' }] }] };
    const draft = await write('workflowTemplates', base.id, acyclic);
    expect(draft.ok, draft.message).toBe(true);
    const v1 = await write('workflowTemplates', base.id, { ...acyclic, publishRequested: true }, draft.row.v);
    expect(v1.ok, v1.message).toBe(true);
    expect(v1.row.d.published.version).toBe(1);
    const assignment = cardFromTemplate(v1.row.d, { title: 'بدأ قبل تعديل القالب', ownerId: member.id }, [], { cardId: 'active-template-cycle-card' });
    expect((await write('productionCards', assignment.id, assignment)).ok).toBe(true);

    const old = db.getRow('productionCards', assignment.id)!;
    const invalid = await write('workflowTemplates', base.id, { ...cyclic, publishRequested: true }, v1.row.v);
    expect(invalid.message).toContain('حلقة');
    expect(db.getRow('workflowTemplates', base.id)?.d.published.version).toBe(1);
    expect(db.getRow('productionCards', assignment.id)).toEqual(old);

    const legacy = { ...base, id: 'unchanged-sequence-template', steps: [step('a'), step('b')] };
    expect((await write('workflowTemplates', legacy.id, legacy)).ok).toBe(true);
    const reverse = { ...cyclic, id: 'explicit-free-then-dependent', steps: [cyclic.steps[0], { ...step('finish'), dependencies: [] }] };
    expect((await write('workflowTemplates', reverse.id, reverse)).ok).toBe(true);
  } finally { close(); }
});
