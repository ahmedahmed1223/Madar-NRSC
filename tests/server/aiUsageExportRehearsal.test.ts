import { Client } from 'pg';
import { expect, it } from 'vitest';
import { runAiUsageExportSchedules } from '../../src/server/aiUsageExportSchedule';
import { hashPassword } from '../../src/server/auth';
import {
  AI_USAGE_EXPORT_PERMISSION, AI_USAGE_REPORT_PERMISSION, AI_USAGE_SCHEDULE_CSV_ENDPOINT, AI_USAGE_SCHEDULE_ENDPOINT,
} from '../../src/shared/aiAdminUsageReport';
import { DEFAULT_ROLE_DEFINITIONS } from '../../src/shared/rbac';
import { createTestServer, DEMO_PASSWORD, loginAgent } from '../helpers';

const stations = ['gaza', 'beirut', 'istanbul', 'cairo'];
const attempts = [800, 1000, 1200, 1400];
const now = Date.parse('2026-12-10T08:00:00Z');
const at = Date.parse('2026-12-03T08:00:00Z');
const headers = { 'X-NRCS-Client': 'web' };
const accountCount = 50;
const rounds = 8;
const p95 = (times: number[]) => Number([...times].sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1].toFixed(2));

it.skipIf(process.env.MADAR_AI_USAGE_EXPORT_REHEARSAL !== '1')(
  'measures authenticated saves during scheduled report creation on four PostgreSQL stations',
  async () => {
    const url = new URL(process.env.POSTGRES_TEST_URL!);
    expect(url.hostname).toBe('127.0.0.1');
    expect(['/madar_ci', '/madar_compatibility']).toContain(url.pathname);
    expect(url.search).toBe('');
    const probe = new Client({ connectionString: url.toString() });
    const fixture = await createTestServer({
      DATABASE_ENGINE: 'postgresql', AI_PERSONAL_USAGE_SUMMARY_ENABLED: 'true', AI_ADMIN_USAGE_REPORT_ENABLED: 'true',
    });
    const { db, app } = fixture;
    const roleId = 'report-load-exporter';
    const people = Array.from({ length: accountCount }, (_, i) => ({
      id: 'report-load-' + i, email: 'report-load-' + i + '@example.test', stationId: stations[i % stations.length],
    }));
    try {
      await probe.connect();
      expect((await probe.query("SELECT current_setting('server_version_num')::int / 10000 AS version")).rows[0].version).toBe(19);
      const schema = db.postgresSchema!;
      expect(schema).toMatch(/^madar_test_[a-f0-9]{12}$/);
      await probe.query('SET search_path TO "' + schema + '"');
      const role = DEFAULT_ROLE_DEFINITIONS[0];
      const settings = db.getRow('settings', 'singleton')!;
      const template = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!.d;
      const password = await hashPassword(DEMO_PASSWORD);
      db.transaction(() => {
        db.writeRow('roles', roleId, {
          ...role, id: roleId, roleCode: 'REPORT_LOAD_EXPORTER', screens: ['reports'],
          isSystemRole: false, permissions: [AI_USAGE_REPORT_PERMISSION, AI_USAGE_EXPORT_PERMISSION],
        }, 100, null);
        db.writeRow('settings', settings.id, {
          ...settings.d, stations: stations.map(id => ({ id, name: id, linkedIds: [] })), moduleAccess: {},
        }, settings.p, null);
        for (const [position, person] of people.entries()) {
          db.writeRow('users', person.id, {
            ...template, ...person, isActive: true, departmentId: 'newsroom',
            ...(position < stations.length && { customRoleId: roleId }),
          }, position, null);
          db.setPassword(person.id, person.email, password, false);
        }
      });
      await probe.query(`
        WITH input AS (
          SELECT station, owner_id, 'load-request-' || station || '-' || n AS request_id,
            'load-attempt-' || station || '-' || n AS attempt_id
          FROM unnest($1::text[], $2::text[], $3::int[]) s(station, owner_id, count)
          CROSS JOIN LATERAL generate_series(1, s.count) n
        ), scopes AS (
          INSERT INTO ai_usage_request_scopes (request_id, scope)
          SELECT request_id, '[' || to_json(owner_id)::text || ',' || to_json(station)::text || ',"newsroom"]'
          FROM input RETURNING request_id
        )
        INSERT INTO ai_usage_attempt_facts (attempt_id, request_id, fact, state, occurred_at)
        SELECT attempt_id, request_id, jsonb_build_object('attemptId', attempt_id, 'requestId', request_id,
          'actorId', owner_id, 'stationId', station, 'departmentId', 'newsroom', 'at', $4::bigint,
          'provider', 'openai', 'modelId', 'rehearsal', 'outcome', 'success', 'usage', jsonb_build_object('total', 20),
          'cost', jsonb_build_object('kind', 'unknown'))::text, 'settled', $4::bigint
        FROM input JOIN scopes USING (request_id)`, [stations, people.slice(0, stations.length).map(person => person.id), attempts, at]);

      const actors = [];
      for (const person of people) actors.push(await loginAgent(app, person.email));
      const exporters = actors.slice(0, stations.length);
      const schedule = async (cadence: 'weekly' | null) => {
        for (const actor of exporters) {
          await actor.put(AI_USAGE_SCHEDULE_ENDPOINT).set(headers).send({ cadence }).expect(200);
        }
      };
      const samples = { control: [] as number[], scheduled: [] as number[] };
      let overlappingSaves = 0;
      async function runRound(phase: keyof typeof samples, round: number, measure: boolean) {
        await schedule(null);
        await schedule('weekly');
        let reportsPending = phase === 'scheduled';
        const saves = actors.map(async (actor, i) => {
          const id = 'report-rehearsal-' + phase + '-' + round + '-' + i;
          const start = performance.now();
          const reply = await actor.post('/api/v1/data/sync').set(headers).send({ ops: [{
            c: 'personalTasks', id, op: 'upsert', d: { title: 'تجربة حفظ', notes: '', dueAt: null, reminderAt: null, completed: false },
          }] }).expect(200);
          if (measure) {
            samples[phase].push(performance.now() - start);
            if (reportsPending) overlappingSaves++;
          }
          expect(reply.body.results).toEqual([expect.objectContaining({ ok: true, row: expect.objectContaining({ id, v: 1 }) })]);
        });
        if (phase === 'scheduled') {
          const reportWork = runAiUsageExportSchedules(db, now).then(count => {
            reportsPending = false;
            expect(count).toBe(stations.length);
          });
          await Promise.all([...saves, reportWork]);
        } else await Promise.all(saves);
      }
      await runRound('control', -1, false);
      await runRound('scheduled', -1, false);
      for (let round = 0; round < rounds; round++) {
        const phases = round % 2 === 0 ? ['control', 'scheduled'] as const : ['scheduled', 'control'] as const;
        for (const phase of phases) await runRound(phase, round, true);
      }
      await runRound('scheduled', -2, false);
      for (const [index, actor] of exporters.entries()) {
        const file = await actor.post(AI_USAGE_SCHEDULE_CSV_ENDPOINT).set(headers).send({ until: '2026-12-07' }).expect(200);
        expect(file.text).toContain('"' + stations[index] + '"');
        expect(file.text).toContain('"total","","attempts","","' + attempts[index] + '"');
        for (const station of stations.filter(id => id !== stations[index])) expect(file.text).not.toContain('"' + station + '"');
      }
      expect(overlappingSaves).toBeGreaterThan(0);
      expect(samples.control).toHaveLength(rounds * accountCount);
      expect(samples.scheduled).toHaveLength(rounds * accountCount);
      const totalSaves = (rounds * 2 + 3) * accountCount;
      const records = await probe.query("SELECT count(*)::int AS n FROM entities WHERE collection = 'personalTasks' AND id LIKE 'report-rehearsal-%' AND deleted = 0");
      expect(records.rows[0].n).toBe(totalSaves);
      process.stdout.write('PostgreSQL scheduled AI exports under save load: ' + JSON.stringify({
        accounts: accountCount, stations: stations.length, attempts: attempts.reduce((sum, n) => sum + n, 0),
        savesPerLeg: samples.control.length, overlap: overlappingSaves, durableSaves: totalSaves,
        controlP95Ms: p95(samples.control), scheduledP95Ms: p95(samples.scheduled),
      }) + '\n');
    } finally { await probe.end(); fixture.close(); }
  },
  180_000,
);
