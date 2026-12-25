import { mkdirSync, writeFileSync } from 'node:fs';
import { compareReadBoundaries } from './indexedTaskLauncherReadIoEvidence.mjs';
import { warmupRounds } from './indexedTaskLauncherSchedule.mjs';
import { compareIndexWrites, measureSaveIngress, type SaveStamp } from './indexedTaskLauncherMeasurements';
import { availableParallelism } from 'node:os';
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
const rounds = Number(process.env.MADAR_SEARCH_REHEARSAL_ROUNDS ?? '12');

type Trial = {
  search: { n: number; p50: number; p95: number; p99: number };
  save: { n: number; p50: number; p95: number; p99: number };
  matched: number; wrong: number; unavailable: number;
};
type LoadResult = {
  stamps: SaveStamp[];
  independent: {control: Trial['save']; saves: Trial['save']; firstMiddleLast: Trial['save'][]; search: Trial['search']};
  baseline: Trial; candidate: Trial; control: Trial['save'];
  warmUpMs: number;
  warmupRounds: number;
  measuredMs: number;
  sample: { firstRare: { id: string }; thirdCommon: unknown[] };
  phaseWindows?: {phase:string;round:number;startedEpochMs:number;endedEpochMs:number}[];
  driverStartedEpochMs?: number;
  driverEndedEpochMs?: number;
  diagnosticReferences?: unknown[][];
};

// Keep the original, including its budget gate, as a required independent
// run. The additional comparison creates a new app, schema and load driver.
const timeout = Math.min(900_000, Math.max(360_000, fixtureSize / 10_000 * rounds * 9_000));
const rehearsal = it.skipIf(process.env.MADAR_SEARCH_REHEARSAL !== '1');
rehearsal('compares PostgreSQL indexed HTTP search for 50 distinct accounts with canonical search and concurrent saves',
  () => measure('legacy'), timeout);
if (process.env.MADAR_SEARCH_COMPARE_REVISIONS === '1') {
  rehearsal('repeats the full search and save budget with the seed revision aligned to imported rows',
    () => measure('aligned'), timeout);
}

// Bulk inserts bypass NewsroomDatabase.nextRev(). On this disposable schema
// only, advance the counter to the imported maximum before app traffic. This
// keeps changedCollectionsSince(before) scoped to the current writes.
async function alignImportedRevisions(sql: Client, schema: string) {
  const target = (await sql.query('SELECT current_schema() AS name')).rows[0].name;
  expect(target).toBe(schema);
  expect(schema).toMatch(/^madar_test_[a-f0-9]{12}$/);
  const result = await sql.query(`UPDATE meta SET value = GREATEST(value::bigint,
    (SELECT MAX(rev) FROM entities))::text WHERE key = 'rev' RETURNING value`);
  expect(result.rowCount).toBe(1);
  expect(result.rows[0].value).toBe(String(1_000_000 + fixtureSize));
  const future = await sql.query(`SELECT COUNT(*)::int AS count FROM entities
    WHERE rev > (SELECT value::bigint FROM meta WHERE key='rev')`);
  expect(future.rows[0].count).toBe(0);
}

async function measure(seed: 'legacy' | 'aligned') {
    if (![10_000, 50_000, 100_000, 500_000].includes(fixtureSize) || ![12, 60, 300].includes(rounds))
      throw new Error('Unsupported search rehearsal dataset or sample count');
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
      if (seed === 'aligned') await alignImportedRevisions(sql, schema);
      const seedRevision = db.currentRev();
      if (seed === 'aligned') expect(seedRevision).toBe(1_000_000 + fixtureSize);
      else expect(seedRevision).toBeLessThan(1_000_001);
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
      // Generate the traffic in an independent event loop. Both HTTP paths
      // run in the same application fixture and use the same database/accounts.
      const eventLoop = monitorEventLoopDelay({ resolution: 10 });
      const cpuStart = process.cpuUsage();
      eventLoop.enable();
      const ingress = measureSaveIngress(db);
      const driver = new Worker(new URL('./indexedTaskLauncherLoadDriver.mjs', import.meta.url), {
        workerData: {
          baselineUrl: canonical.baseUrl, candidateUrl: indexed.baseUrl, scopeId: db.dbId,
          actors, queries, writer, rounds,
        },
      });
      let results: LoadResult;
      try {
        results = await new Promise<LoadResult>((resolve, reject) => {
          driver.once('message', resolve);
          driver.once('error', reject);
          driver.once('exit', code => reject(new Error(`Search load driver exited without reporting results (${code})`)));
        });
      } finally {
        ingress.stop();
        eventLoop.disable();
        await driver.terminate();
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
      const diagnostic = await sql.query<{ id: string }>(`SELECT id FROM entities WHERE collection='tasks'
        AND deleted=0 AND id LIKE 'search-save-separate-%' ORDER BY id`);
      const expectedDiagnostic = ['search-save-separate-prime-0', ...['control', 'mixed'].flatMap(
        phase => Array.from({ length: rounds }, (_, i) => `search-save-separate-${phase}-${i}`),
      )].sort();
      expect(diagnostic.rows.map(row => row.id).sort()).toEqual(expectedDiagnostic);
      expect(results.independent.search.n).toBe(ownerCount * rounds);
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
      const phases = ingress.summarize(results.stamps);
      const trace = ingress.traceReport(results.stamps);
      if (trace) {
        mkdirSync('trace-results', { recursive: true });
        writeFileSync(`trace-results/${seed}-business-trace.json`, JSON.stringify({...trace,schema,phaseWindows:results.phaseWindows,driverStartedEpochMs:results.driverStartedEpochMs,driverEndedEpochMs:results.driverEndedEpochMs}));
        console.log('Business trace recorded:', JSON.stringify({ seed, records: trace.records.length,
          tail: Object.fromEntries(Object.entries(trace.tail).map(([phase, records]) =>
            [phase, records.map(({ spans, ...timing }) => timing)])) }));
      }
      console.log('Search HTTP transport:', process.env.MADAR_SEARCH_SHARED_FETCH === '1' ? 'shared fetch' : 'per-account keep-alive');
      expect(candidate.search.n).toBe(ownerCount * rounds);
      expect(candidate.save.n).toBe(rounds);
      expect(control.n).toBe(rounds);
      expect(phases['save-only'].minReadersAtIngress).toBe(0);
      expect(phases.indexed.minReadersAtIngress).toBe(ownerCount);
      expect(phases.indexed.fullBursts).toBe(rounds);
      if (seed === 'aligned') {
        // All actual HTTP saves, including warmup, must advance past the seed.
        const newer = await sql.query(`SELECT COUNT(*)::int AS count, MAX(rev) AS latest
          FROM entities WHERE collection='tasks' AND deleted=0 AND id LIKE 'search-save-%' AND rev > $1`, [seedRevision]);
        expect(newer.rows[0].count).toBe(expectedSaveIds.length + expectedWarmupIds.length + expectedDiagnostic.length);
        expect(Number(newer.rows[0].latest)).toBeLessThanOrEqual(db.currentRev());
      }
      console.log('Independent writer:', JSON.stringify({ seed, ...results.independent }));
      console.log('Indexed search rehearsal:', JSON.stringify({
        seed, seedRevision, phases,
        actors: actors.length, stations: stations.length, tasks: fixtureSize, indexMs, indexBytes,
        control, baseline, candidate, writeOverhead, warmUpMs, measuredMs, resources, indexPlan,
        verifiedSavedRows: saved.rowCount, verifiedWarmupRows: warmupIds.length, warmupRounds, gate,
      }));
      expect(baseline).toMatchObject({ matched: ownerCount * rounds, wrong: 0, unavailable: 0 });
      expect(candidate).toMatchObject({ matched: ownerCount * rounds, wrong: 0, unavailable: 0 });
      // Supplemental read-only probe, after the original gate measurement. No new
      // task writes, no fit of the budget or samples; original comparisons remain mandatory.
      let readerProbeComplete = true;
      if (process.env.MADAR_SEARCH_READ_IO_TRACE === '1') {
        const reportPath = `trace-results/${seed}-reader-io.json`;
        const epoch = () => performance.timeOrigin + performance.now();
        const appName = 'madar-nrcs-indexed:' + schema;
        const boundary = async () => {
          const pids = await db.flushIndexedDiagnosticReadStats();
          const startedEpochMs = epoch();
          const { rows } = await sql.query(`
            SELECT a.pid,a.application_name,a.backend_start::text AS backend_start,a.state,
              to_jsonb(w) AS wal, (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.object,i.context)
                FROM pg_stat_get_backend_io(a.pid) i) AS io
            FROM pg_stat_activity a CROSS JOIN LATERAL pg_stat_get_backend_wal(a.pid) w
            WHERE a.datname=current_database() AND a.application_name=$1
            ORDER BY a.pid`,[appName]);
          return {pids,rows,startedEpochMs,endedEpochMs:epoch()};
        };
        try {
          if (process.env.GITHUB_ACTIONS !== 'true' || new URL(connectionString).pathname !== '/madar_search' ||
              !results.diagnosticReferences || !results.phaseWindows ||
              results.phaseWindows.filter(window=>window.phase==='indexed').length !== rounds ||
              results.phaseWindows.filter(window=>window.phase==='incumbent').length !== rounds ||
              results.phaseWindows.filter(window=>window.phase==='save-only').length !== rounds)
            throw new Error('Invalid isolated read diagnostic workload');
          const activity = async () => (await sql.query(`SELECT
            md5(COALESCE(string_agg(id || ':' || last_seen_at, ',' ORDER BY id),'')) AS sessions,
            (SELECT value FROM meta WHERE key='rev') AS rev FROM sessions`)).rows[0];
          // Renew the same synthetic users' sessions before the diagnostic boundary,
          // not during measured rounds. Avoid a five-minute presence touch in this probe.
          for (const actor of actors) actor.cookie=await login(actor.email);
          const primed=await Promise.all(actors.map(actor=>search(indexed.baseUrl,actor,queries[1])));
          if(primed.some((response,i)=>response.status!==200||JSON.stringify(response.hits)!==JSON.stringify(results.diagnosticReferences![1][i])))
            throw new Error('Reader priming unavailable');
          const earlier = await activity();
          const before = await boundary();
          const probeStartedEpochMs = epoch();
          let matched=0, wrong=0, unavailable=0, businessDispatches=0;
          const refs=results.diagnosticReferences;
          const dispatch=db.dispatchBusiness;
          db.dispatchBusiness=async request=>{businessDispatches++;return dispatch.call(db,request);};
          try {
            for (let round=0;round<rounds;round++) {
              const kind=round%queries.length;
              const responses=await Promise.all(actors.map(actor=>search(indexed.baseUrl,actor,queries[kind])));
              responses.forEach((response,i)=>{
                if(response.status!==200) unavailable++;
                else if(JSON.stringify(response.hits)!==JSON.stringify(refs[kind][i])) wrong++;
                else matched++;
              });
            }
          } finally { db.dispatchBusiness=dispatch; }
          const probeEndedEpochMs = epoch();
          const after=await boundary();
          const later=await activity();
          const sessionChanged=earlier.sessions!==later.sessions, revisionChanged=earlier.rev!==later.rev;
          const comparison=compareReadBoundaries(before,after,appName);
          readerProbeComplete=comparison.complete&&matched===ownerCount*rounds&&wrong===0&&unavailable===0&&
            !sessionChanged&&!revisionChanged&&businessDispatches===0;
          writeFileSync(reportPath,JSON.stringify({schema,seed,tasks:fixtureSize,rounds,matched,wrong,unavailable,
            probeStartedEpochMs,probeEndedEpochMs,before,after,comparison,sessionChanged,revisionChanged,businessDispatches,complete:readerProbeComplete}));
          console.log('Supplemental reader-only I/O probe:',JSON.stringify({seed,rounds,matched,wrong,unavailable,
            pids:before.pids.length,sessionChanged,revisionChanged,businessDispatches,complete:readerProbeComplete,comparison}));
        } catch {
          // Never log arbitrary errors or payloads; preserve other required checks.
          readerProbeComplete=false;
          writeFileSync(reportPath,JSON.stringify({schema,seed,complete:false,reason:'probe or boundary failed'}));
          console.log('Supplemental reader-only I/O probe incomplete:',seed);
        }
      }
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
      // The main trial keeps the index present for all arms. Isolate maintenance
      // after the original gate, identity and rollover measurements are complete.
      const maintenance = await compareIndexWrites(sql, indexed.baseUrl, writer);
      console.log('Isolated index maintenance:', JSON.stringify({ seed, ...maintenance }));
      if (process.env.MADAR_SEARCH_ENFORCE_BUDGET === '1') {
        expect([60, 300]).toContain(rounds);
        expect(gate).toBe(true);
      }
      expect(readerProbeComplete).toBe(true);
    } finally {
      await Promise.all(listeners.map(server => server.close()));
      fixture.close();
      if (db.postgresSchema) await sql.query(`DROP SCHEMA IF EXISTS "${db.postgresSchema}" CASCADE`).catch(() => {});
      await sql.end();
    }
}
