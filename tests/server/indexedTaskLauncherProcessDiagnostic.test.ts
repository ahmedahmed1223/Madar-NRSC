import { warmupRounds } from './indexedTaskLauncherSchedule.mjs';
import { ChildProcess, fork } from 'node:child_process';
import { once } from 'node:events';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { hashPassword } from '../../src/server/auth';
import { loadConfig } from '../../src/server/config';
import { assignedTaskSearchCandidateDDL, assignedTaskSearchIndexName, assignedTaskSearchPageSQL,
  assignedTaskSearchPageSize, assignedTaskSearchReplacementIndexName } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { compilePostgresStatement } from '../../src/server/postgres/statements';
import { createTestServer, DEMO_PASSWORD, listen } from '../helpers';

const searchRoute = '/api/v1/data/task-launcher-search';
const headers = { 'X-NRCS-Client': 'web', 'Content-Type': 'application/json' };
const queries = ['متابعة الخبر', 'علامة نادرة', 'عبارة بلا نتيجة'];
const ownerCount = 50;
const fixtureSize = Number(process.env.MADAR_SEARCH_REHEARSAL_TASKS ?? '10000');
const rounds = Number(process.env.MADAR_SEARCH_REHEARSAL_ROUNDS ?? '60');
const generator = process.env.MADAR_G03_GENERATOR ?? 'child';

type Trial = {
  search: { n: number; p50: number; p95: number; p99: number };
  save: { n: number; p50: number; p95: number; p99: number };
  matched: number; wrong: number; unavailable: number;
};
type LoadResult = {
  baseline: Trial; candidate: Trial; control: Trial['save'];
  warmUpMs: number;
  warmupRounds: number;
  measuredMs: number;
  independent: { control: Trial['save']; saves: Trial['save']; search: Trial['search'] };
  generatorPid?: number;
  generatorProcessCpuMs?: number;
  sample: { firstRare: { id: string }; thirdCommon: unknown[] };
};

it.skipIf(process.env.MADAR_G03_PROCESS_DIAGNOSTIC !== '1')(
  'compares the unchanged HTTP load driver inside the application process or in a separate process',
  async () => {
    if (![10_000, 50_000, 100_000, 500_000].includes(fixtureSize) || rounds !== 60 ||
        (generator !== 'child' && generator !== 'worker'))
      throw new Error('The process diagnostic requires 60 rounds with a supported dataset and generator');
    const connectionString = process.env.POSTGRES_TEST_URL;
    if (!connectionString || new URL(connectionString).hostname !== '127.0.0.1') {
      throw new Error('Search rehearsal requires a disposable PostgreSQL loopback fixture');
    }
    const fixture = await createTestServer({ DATABASE_ENGINE: 'postgresql' });
    const { db, config } = fixture;
    const sql = new Client({ connectionString });
    const listeners: Awaited<ReturnType<typeof listen>>[] = [];
    const stations = ['gaza', 'beirut', 'istanbul', 'cairo'];
    try {
      await sql.connect();
      const schema = db.postgresSchema!;
      expect(schema).toMatch(/^madar_test_[a-f0-9]{12}$/);
      expect((await sql.query("SELECT current_setting('server_version_num')::int / 10000 AS major")).rows[0].major).toBe(19);
      await sql.query(`SET search_path TO "${schema}"`);
      const settings = db.getRow('settings', 'singleton')!;
      db.writeRow('settings', settings.id, {
        ...settings.d, stations: stations.map(id => ({ id, name: id, linkedIds: [] })), moduleAccess: {},
      }, settings.p, null);
      const reporter = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!.d;
      const password = await hashPassword(DEMO_PASSWORD);
      const people = Array.from({ length: ownerCount }, (_, index) => ({
        id: 'search-rehearsal-' + index,
        email: 'search-rehearsal-' + index + '@example.test',
        stationId: stations[index % stations.length],
      }));
      db.transaction(() => {
        for (const [position, person] of people.entries()) {
          db.writeRow('users', person.id, {
            ...reporter, ...person, isActive: true,
            customPermissions: ['work.assigned_only', 'tasks.view', '!tasks.create_assign', '!cards.manage'],
          }, position, null);
          db.setPassword(person.id, person.email, password, false);
        }
      });
      await sql.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
        SELECT 'tasks', item_id, jsonb_build_object('id',item_id,'stationId',
          ($1::text[])[owner_idx % cardinality($1::text[]) + 1],
          'assigneeId', CASE WHEN n <= $2::int * 200 THEN 'search-rehearsal-' || owner_idx ELSE 'other-fixture-user' END,
          'title', CASE WHEN n <= $2::int THEN 'عَلامَةٌ نَادِرَة' WHEN n % 3 = 0 THEN 'مُتَابَعَةُ الخَبَر'
            ELSE 'تحضير مادة في المحطة' END, 'status', 'TODO'), n % 11, n + 1000000, 0, 'fixture', 'fixture'
        FROM generate_series(1,$3::int) n
        CROSS JOIN LATERAL (SELECT (n - 1) % $2::int AS owner_idx, 'search-load-' || n AS item_id) ids`,
      [stations, ownerCount, fixtureSize]);
      const indexStart = performance.now();
      await sql.query(assignedTaskSearchCandidateDDL(true));
      const indexMs = Math.round(performance.now() - indexStart);
      const indexBytes = Number((await sql.query('SELECT pg_relation_size($1::regclass) AS size', [assignedTaskSearchIndexName])).rows[0].size);
      await sql.query('ANALYZE entities');
      const candidatePlan = async (seek: boolean) => {
        const statement = compilePostgresStatement(assignedTaskSearchPageSQL(seek));
        const parameters = seek
          ? [people[0].id, 0, 'search-load-1', assignedTaskSearchPageSize]
          : [people[0].id, assignedTaskSearchPageSize];
        const [result] = (await sql.query('EXPLAIN (FORMAT JSON) ' + statement.text, statement.bind(parameters))).rows;
        type PlanNode = { 'Index Name'?: string; Plans?: PlanNode[] };
        const usesIndex = (plan?: PlanNode): boolean =>
          plan?.['Index Name'] === assignedTaskSearchIndexName || plan?.Plans?.some(usesIndex) === true;
        return usesIndex(result?.['QUERY PLAN']?.[0]?.Plan);
      };
      const indexPlan = { firstPage: await candidatePlan(false), cursorPage: await candidatePlan(true) };
      expect(indexPlan).toEqual({ firstPage: true, cursorPage: true });

      const canonical = await listen(fixture.app);
      listeners.push(canonical);
      const configured = createApp(db, { ...config, experimentalAssignedTaskSearch: true }).app;
      const indexed = await listen(configured);
      listeners.push(indexed);
      expect(loadConfig({ NODE_ENV: 'production', EXPERIMENTAL_ASSIGNED_TASK_SEARCH: 'true',
        SESSION_SECRET: 'disposable-rehearsal-secret-do-not-use', COOKIE_SECURE: 'false' }).experimentalAssignedTaskSearch).toBe(false);
      async function login(email: string) {
        const res = await fetch(canonical.baseUrl + '/api/v1/auth/login', {
          method: 'POST', headers, body: JSON.stringify({ email, password: DEMO_PASSWORD }),
        });
        await res.text();
        expect(res.status).toBe(200);
        return res.headers.getSetCookie().map(cookie => cookie.split(';', 1)[0]).join('; ');
      }
      const actors = [];
      for (const person of people) actors.push({ ...person, cookie: await login(person.email) });
      const writer = await login('admin@akhbar.tv');
      async function search(baseUrl: string, actor: typeof actors[number], query: string) {
        const start = performance.now();
        const res = await fetch(baseUrl + searchRoute, {
          method: 'POST', headers: { ...headers, Cookie: actor.cookie },
          body: JSON.stringify({ query, scope: { userId: actor.id, dbId: db.dbId } }),
        });
        const body = await res.json();
        return { status: res.status, hits: body.hits, ms: performance.now() - start };
      }
      // Before and after use the same driver module, accounts, and HTTP app.
      const input = {
        baselineUrl: canonical.baseUrl, candidateUrl: indexed.baseUrl, scopeId: db.dbId,
        actors, queries, writer, rounds,
      };
      const eventLoop = monitorEventLoopDelay({ resolution: 10 });
      const cpuStart = process.cpuUsage();
      eventLoop.enable();
      const driver = generator === 'child'
        ? fork(fileURLToPath(new URL('./indexedTaskLauncherLoadProcess.mjs', import.meta.url)), [], {
          execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
        })
        : new Worker(new URL('./indexedTaskLauncherLoadDriver.mjs', import.meta.url), { workerData: input });
      let results: LoadResult;
      try {
        results = await new Promise<LoadResult>((resolve, reject) => {
          driver.once('message', resolve);
          driver.once('error', reject);
          driver.once('exit', code => reject(new Error('Search load diagnostic exited without returning results: ' + code)));
          if (driver instanceof ChildProcess)
            driver.send(input, error => { if (error) reject(error); });
        });
        if (driver instanceof ChildProcess) {
          expect(results.generatorPid).toBe(driver.pid);
          expect(results.generatorPid).not.toBe(process.pid);
        }
      } finally {
        eventLoop.disable();
        if (driver instanceof Worker) await driver.terminate();
        else if (driver.pid && driver.exitCode === null && driver.signalCode === null) {
          const exited = once(driver, 'exit').catch(() => {});
          if (driver.kill()) await exited;
        }
      }
      const { baseline, candidate, control, sample, warmUpMs, measuredMs } = results;
      const cpu = process.cpuUsage(cpuStart);
      const resources = {
        node: process.version, platform: process.platform, arch: process.arch,
        logicalProcessors: availableParallelism(), processCpuMs: Math.round((cpu.user + cpu.system) / 1000),
        rssMiB: Math.round(process.memoryUsage().rss / (1024 * 1024)),
        eventLoopP95Ms: Math.round(eventLoop.percentile(95) / 100_000) / 10,
        eventLoopMaxMs: Math.round(eventLoop.max / 100_000) / 10,
      };
      const saveRatio = candidate.save.p95 / control.p95;
      const writeOverhead = Math.round(1000 * (saveRatio - 1)) / 10;
      // Validate the committed rows after measurement so the verifier cannot distort either control.
      // The current driver also exercises a separate writer after the original
      // arms. Verify its committed IDs separately without changing the gate.
      const independent = await sql.query<{ id: string }>(`SELECT id FROM entities
        WHERE collection='tasks' AND deleted=0 AND id LIKE 'search-save-separate-%' ORDER BY id`);
      const expectedIndependent = ['search-save-separate-prime-0', ...['control', 'mixed'].flatMap(
        phase => Array.from({ length: rounds }, (_, i) => `search-save-separate-${phase}-${i}`),
      )].sort();
      expect(independent.rows.map(row => row.id).sort()).toEqual(expectedIndependent);
      expect(results.independent.search.n).toBe(ownerCount * rounds);
      expect(results.independent.control.n).toBe(rounds);
      expect(results.independent.saves.n).toBe(rounds);
      const saved = await sql.query<{ id: string }>(`SELECT id FROM entities
        WHERE collection='tasks' AND deleted=0 AND id LIKE 'search-save-%' AND id NOT LIKE 'search-save-separate-%' ORDER BY id`);
      const expectedSaveIds = ['search-save-prime-0', ...['save-only', 'incumbent', 'indexed'].flatMap(
        phase => Array.from({ length: rounds }, (_, round) => `search-save-${phase}-${round}`),
      )].sort();
      const expectedWarmupIds = ['save-only', 'incumbent', 'indexed'].flatMap(
        phase => Array.from({ length: warmupRounds }, (_, round) => `search-save-warmup-${phase}-${round}`),
      ).sort();
      const warmupIds = saved.rows.map(row => row.id).filter(id => id.startsWith('search-save-warmup-')).sort();
      expect(warmupIds).toEqual(expectedWarmupIds);
      expect(saved.rows.map(row => row.id).filter(id => !id.startsWith('search-save-warmup-')).sort()).toEqual(expectedSaveIds);
      expect(results.warmupRounds).toBe(warmupRounds);
      const gate = candidate.search.p95 < 500 && candidate.search.p99 < 1000 && saveRatio <= 1.1 &&
        candidate.wrong === 0 && candidate.unavailable === 0;
      console.log('G03 process separation diagnostic:', JSON.stringify({
        generator, applicationPid: process.pid, generatorPid: results.generatorPid ?? process.pid,
        generatorProcessCpuMs: results.generatorProcessCpuMs,
        actors: actors.length, stations: stations.length, tasks: fixtureSize, indexMs, indexBytes,
        control, baseline, candidate, writeOverhead, warmUpMs, measuredMs, resources, indexPlan,
        verifiedSavedRows: saved.rowCount, verifiedWarmupRows: warmupIds.length, warmupRounds, verifiedIndependentRows: independent.rowCount, gate,
      }));
      expect(baseline).toMatchObject({ matched: ownerCount * rounds, wrong: 0, unavailable: 0 });
      expect(candidate).toMatchObject({ matched: ownerCount * rounds, wrong: 0, unavailable: 0 });
      expect(control.n).toBe(rounds);
      expect(candidate.save.n).toBe(rounds);
      expect(baseline.save.n).toBe(rounds);
      // Keep an attested version present throughout the rebuild and rollover.
      const verifyWhileChangingIndex = async (statement: string) => {
        const [, results] = await Promise.all([
          sql.query(statement),
          Promise.all(Array.from({ length: 8 }, () => search(indexed.baseUrl, actors[0], queries[1]))),
        ]);
        for (const result of results) expect(result).toMatchObject({ status: 200, hits: [sample.firstRare] });
      };
      await verifyWhileChangingIndex(assignedTaskSearchCandidateDDL(true, assignedTaskSearchReplacementIndexName));
      await verifyWhileChangingIndex('DROP INDEX CONCURRENTLY ' + assignedTaskSearchIndexName);
      expect(await search(indexed.baseUrl, actors[0], queries[1])).toMatchObject({
        status: 200, hits: [sample.firstRare],
      });
      // Changing ownership is observable on the next authorized read.
      const hit = sample.firstRare;
      const changed = db.getRow('tasks', hit.id)!;
      db.writeRow('tasks', changed.id, { ...changed.d, assigneeId: actors[1].id }, changed.p, null);
      expect(await search(indexed.baseUrl, actors[0], queries[1])).toMatchObject({ status: 200, hits: [] });
      expect((await search(indexed.baseUrl, actors[1], queries[1])).hits)
        .toContainEqual(expect.objectContaining({ id: hit.id }));
      const account = db.getRow('users', actors[0].id)!;
      db.writeRow('users', account.id, { ...account.d, customPermissions: ['!tasks.view', 'work.assigned_only'] }, account.p, null);
      expect(await search(indexed.baseUrl, actors[0], queries[0])).toMatchObject({ status: 403, hits: undefined });

      db.setPassword(actors[3].id, actors[3].email, password, true);
      expect(await search(indexed.baseUrl, actors[3], queries[0])).toMatchObject({ status: 403, hits: undefined });

      // A missing index is an explicit unavailable result, never a silent scan.
      await sql.query('DROP INDEX ' + assignedTaskSearchReplacementIndexName);
      expect(await search(indexed.baseUrl, actors[2], queries[0])).toMatchObject({ status: 503, hits: undefined });
      expect((await search(canonical.baseUrl, actors[2], queries[0])).hits).toEqual(sample.thirdCommon);
      expect(gate).toBe(true);
    } finally {
      await Promise.all(listeners.map(server => server.close()));
      fixture.close();
      if (db.postgresSchema) await sql.query(`DROP SCHEMA IF EXISTS "${db.postgresSchema}" CASCADE`).catch(() => {});
      await sql.end();
    }
  },
  Math.min(900_000, Math.max(180_000, fixtureSize / 10_000 * rounds * 9_000)),
);
