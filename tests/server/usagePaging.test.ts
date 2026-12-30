import { expect, it } from 'vitest';
import { createTestServer } from '../helpers';

it('reads authorized usage through wholly excluded pages without exposing a cursor or unrelated fields', async () => {
  const fixture = await createTestServer();
  try {
    const { db } = fixture;
    const start = '2024-01-01T00:00:00.000Z';
    const end = '2024-01-02T00:00:00.000Z';
    const ids = ['reader'];
    const action = { userId: 'reader', timestamp: start, action: 'CREATE', entityType: 'NEWS', operationId: 'example', details: 'PRIVATE' };
    db.transaction(() => {
      // Keep the first two physical pages out of scope by employee and end date, respectively.
      for (let page = 0; page < 22; page++) {
        const args:string[] = [];
        const rows = Array.from({length:100}, (_,i) => {
          const id = 'excluded-' + String(page * 100 + i).padStart(5, '0');
          const fields = page < 11 ? { userId:'other' } : { timestamp:end };
          args.push(id, JSON.stringify({...action, id, ...fields}), start, start);
          return "('activityLogs',?,?,1,1,1,0,?,?)";
        });
        (db as any).db.prepare('INSERT INTO entities (collection,id,data,position,version,rev,deleted,created_at,updated_at) VALUES ' + rows.join(',')).run(...args);
      }
      db.writeRow('activityLogs', 'visible', {...action, id:'visible'}, 1, null);
    });
    const records:object[] = [];
    await db.scanUserUsageEvents('activityLogs', ids, start, end, row => records.push(row));
    expect(records).toMatchObject([{ id:'visible', user_id:'reader', timestamp:start, entity_type:'NEWS', action_type:'CREATE' }]);
    expect(JSON.stringify(records)).not.toMatch(/PRIVATE|excluded|scan_after/);
    const item = { id:'review', userId:'reader', createdAt:start, actionType:'CG_COMMAND', stationId:'gaza',
      cgHistory:{ stationId:'gaza', actorStationId:'beirut', actorDepartmentId:'news', operationId:'retry', details:'PRIVATE' } };
    db.writeRow('auditLogs', item.id, item, 1, null);
    db.writeRow('auditLogs', 'login', {...item, id:'login', actionType:'LOGIN'}, 1, null);
    const audit:object[] = [];
    await db.scanUserUsageEvents('auditLogs', ids, start, end, row => audit.push(row));
    expect(audit).toMatchObject([{ id:'review', timestamp:start, station_id:'beirut', target_station_id:'gaza',
      cg_station_id:'gaza', department_id:'news', operation_id:'retry' }]);
    expect(JSON.stringify(audit)).not.toMatch(/PRIVATE|scan_after/);
  } finally { fixture.close(); }
});
