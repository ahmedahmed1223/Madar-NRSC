import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { dmChannel } from '../../src/shared/chat';
import { applyDepartments, departmentsOf } from '../../src/shared/departments';

it('marks a custom channel read using the database department configuration', async () => {
  const server = await createTestServer();
  try {
    const settings = server.db.getRow('settings', 'singleton')!;
    const configured = [...departmentsOf(settings.d), { id: 'edit-istanbul', name: 'تحرير إسطنبول' }];
    server.db.writeRow('settings', 'singleton', { ...settings.d, departments: configured }, settings.p, null);
    const colleague = server.db.getRow('users', 'usr-3')!;
    const agent = await loginAgent(server.app, colleague.d.email);
    // The database can contain a scoped department before other request contexts refresh.
    applyDepartments(configured.filter(department => department.id !== 'edit-istanbul'));
    const old = server.db.writeRow('chatReads', colleague.id, {
      id: colleague.id, userId: colleague.id, seen: { 'removed-section': '2026-11-28T09:00:00.000Z' },
    }, 0, colleague.id);
    const headers = { 'X-NRCS-Client': 'web' };
    const channels = ['edit-istanbul', 'general', dmChannel(colleague.id, 'usr-2'), 'grp:group-1'];
    let version = old.v;
    const seen: Record<string, string> = { 'removed-section': '2026-11-28T09:00:00.000Z' };
    for (const channel of channels) {
      seen[channel] = '2026-11-30T09:00:00.000Z';
      const result = await agent.post('/api/v1/data/sync').set(headers).send({
        ops: [{ c: 'chatReads', op: 'upsert', id: colleague.id, baseV: version,
          d: { id: colleague.id, userId: colleague.id, seen } }],
      });
      expect(result.status).toBe(200);
      const saved = server.db.getRow('chatReads', colleague.id)!;
      expect(saved.d.seen[channel]).toBe(seen[channel]);
      expect(saved.d.seen).not.toHaveProperty('removed-section');
      delete seen['removed-section'];
      version = saved.v;
    }
    expect(server.db.getRow('chatReads', colleague.id)?.d.seen).toEqual(seen);
  } finally {
    server.close();
  }
});
