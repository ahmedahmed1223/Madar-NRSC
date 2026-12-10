import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const header = { 'X-NRCS-Client': 'web' };

it('rejects a second authorized editor saving a task from a stale revision and allows an explicit rebase', async () => {
  const server = await createTestServer();
  try {
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const director = await loginAgent(server.app, 'director@akhbar.tv');
    const id = 'g02-two-editor-task';
    server.db.writeRow('tasks', id, {
      id,
      title: 'تكليف غرفة الأخبار',
      description: 'الوصف الأصلي',
      departmentId: 'newsroom',
      status: 'TODO',
      priority: 'NORMAL',
    }, 0, null);
    const base = server.db.getRow('tasks', id)!;
    const write = (actor: typeof editor, row: typeof base, patch: Record<string, unknown>) => actor
      .post('/api/v1/data/sync')
      .set(header)
      .send({ ops: [{ c: 'tasks', id, op: 'upsert', baseV: row.v, d: { ...row.d, ...patch } }] });

    const first = await write(editor, base, { description: 'تحديث المحرر الأول' }).expect(200);
    expect(first.body.results[0]).toMatchObject({ ok: true, row: { d: { description: 'تحديث المحرر الأول' } } });

    const stale = await write(director, base, { description: 'تحديث المدير من نسخة قديمة' }).expect(200);
    expect(stale.body.results[0]).toMatchObject({
      ok: false,
      code: 'CONFLICT',
      current: { id, d: { description: 'تحديث المحرر الأول' } },
    });
    expect(server.db.getRow('tasks', id)).toMatchObject({ d: { description: 'تحديث المحرر الأول' } });

    const latest = server.db.getRow('tasks', id)!;
    const rebased = await write(director, latest, { title: 'عنوان بعد مراجعة النسخة الحالية' }).expect(200);
    expect(rebased.body.results[0]).toMatchObject({ ok: true });
    expect(server.db.getRow('tasks', id)).toMatchObject({ d: {
      title: 'عنوان بعد مراجعة النسخة الحالية',
      description: 'تحديث المحرر الأول',
    } });
  } finally {
    server.close();
  }
});
