import { describe, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

describe('HR roster source authorization', () => {
  it('allows a scoped producer only their authorized station and denies another user the same aggregate', async () => {
    const server = await createTestServer();
    try {
      const settings = server.db.getRow('settings','singleton')!;
      server.db.writeRow('settings', settings.id, { ...settings.d, stations: [
        { id:'gaza', name:'غزة', linkedIds:[] }, { id:'beirut', name:'بيروت', linkedIds:[] },
      ] }, settings.p, null);
      const fixtureUsers = [['usr-4','gaza','producer'], ['usr-3','beirut','outsider']];
      for (const [id, stationId, label] of fixtureUsers) {
        const row = server.db.getRow('users', id)!;
        server.db.writeRow('users', id, { ...row.d, stationId, departmentId:'production', fullName:label,
          ...(id === 'usr-4' ? { role:'STATION_MANAGER', roleId:'role-station-manager', stationScopeIds:['gaza'] } : {}) }, row.p, null);
      }
      const manager = await loginAgent(server.app,'producer@akhbar.tv');
      const outsider = await loginAgent(server.app,'journalist@akhbar.tv');
      const scope={stationId:'gaza',departmentId:'production',from:'2036-01-01',to:'2036-01-07'};
      const response = await manager.get('/api/v1/roster-center').query(scope).expect(200);
      expect(response.body.canManagePolicy).toBe(true);
      expect(response.body.members.map((member:{id:string})=>member.id)).toContain('usr-4');
      expect(response.body.members.map((member:{id:string})=>member.id)).not.toContain('usr-3');
      expect(response.body.report.actualHours).toBeNull();
      await manager.get('/api/v1/roster-center').query({...scope,stationId:'beirut'}).expect(403);
      await outsider.get('/api/v1/roster-center').query(scope).expect(403);
      await manager.get('/api/v1/roster-center').query({...scope,to:'2036-02-02'}).expect(400);
    } finally { await server.close(); }
  });
});
