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
  assignedTaskSearchPageSize, assignedTaskSearchEligibilitySQL, planUsesPrimaryAssignedTaskIndex, assignedTaskSearchReplacementIndexName } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { assignedTaskOwnerSql as owner, activeTaskSql as live } from '../../src/server/postgres/taskAssignmentSql';
import { compilePostgresStatement } from '../../src/server/postgres/statements';
import { createTestServer, DEMO_PASSWORD, listen } from '../helpers';

const searchRoute = '/api/v1/data/task-launcher-search';
const headers = { 'X-NRCS-Client': 'web', 'Content-Type': 'application/json' };
const queries = ['متابعة الخبر', 'علامة نادرة', 'عبارة بلا نتيجة'];
const ownerCount = 50;
const fixtureSize = Number(process.env.MADAR_SEARCH_REHEARSAL_TASKS ?? '10000');
const rounds = Number(process.env.MADAR_SEARCH_REHEARSAL_ROUNDS ?? '12');
const productionServing = process.env.MADAR_SEARCH_REHEARSAL_PRODUCTION_SERVING === '1';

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
      if (process.env.MADAR_SEARCH_LOCAL_PLAN_DIAGNOSTIC === '1') {
        expect(seed).toBe('legacy');
        const initialSettings = (await sql.query("SELECT current_setting('enable_bitmapscan') AS bitmap,current_setting('enable_seqscan') AS seq")).rows[0];
        expect(initialSettings).toEqual({bitmap:'on',seq:'on'});
        type LocalMode = 'default'|'bitmap-off'|'bitmap-and-seq-off';
        const variants: LocalMode[]=['default','bitmap-off','bitmap-and-seq-off'];
        const selected = `FROM entities WHERE ${live} AND ${owner}=?`;
        const keyPage = `SELECT id,position ${selected} ORDER BY position,id LIMIT ?`;
        const cursorPage = `SELECT id,position ${selected} AND (position,id)>(?,?) ORDER BY position,id LIMIT ?`;
        const summarize = (node:any):any => !node ? null : Object.fromEntries([
          ...['Node Type','Relation Name','Index Name','Plan Rows','Startup Cost','Total Cost','Actual Rows','Actual Loops','Rows Removed by Filter','Rows Removed by Index Recheck','Heap Fetches','Shared Hit Blocks','Shared Read Blocks'].filter(k=>node[k]!==undefined).map(k=>[k,node[k]]),
          ['Owner condition',typeof node['Index Cond']==='string' && (node['Index Cond'].includes('search-rehearsal-') || node['Index Cond'].includes('plan-local-') || node['Index Cond'].includes('other-fixture-user'))],
          ['Plans',(node.Plans??[]).map(summarize)]]);
        const trial = async (label:string, population:number, mode:LocalMode, statementSql:string, args:unknown[]) => {
          const statement=compilePostgresStatement(statementSql);
          await sql.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
          try {
            if (mode !== 'default') await sql.query("SELECT set_config('enable_bitmapscan','off',true)");
            if (mode === 'bitmap-and-seq-off') await sql.query("SELECT set_config('enable_seqscan','off',true)");
            const settings = (await sql.query("SELECT current_setting('enable_bitmapscan') AS bitmap,current_setting('enable_seqscan') AS seq,current_setting('transaction_read_only') AS read_only,current_setting('transaction_isolation') AS isolation")).rows[0];
            expect(settings.read_only).toBe('on'); expect(settings.isolation).toBe('repeatable read');
            const [result]=(await sql.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+statement.text,statement.bind(args))).rows;
            const raw = typeof result['QUERY PLAN']==='string' ? JSON.parse(result['QUERY PLAN']) : result['QUERY PLAN'];
            const strict=planUsesPrimaryAssignedTaskIndex(result['QUERY PLAN']);
            console.log('Local eligibility plan:',JSON.stringify({size:fixtureSize,population,label,mode,settings,strict,plan:summarize(raw[0]?.Plan),executionMs:raw[0]?.['Execution Time']}));
            console.log('Local eligibility plan full:',JSON.stringify({size:fixtureSize,population,label,mode,raw}));
          } finally { await sql.query('ROLLBACK'); }
          expect((await sql.query("SELECT current_setting('enable_bitmapscan') AS bitmap,current_setting('enable_seqscan') AS seq")).rows[0]).toEqual(initialSettings);
        };
        // Before any extra rows, use the exact original seed/distribution and default stats.
        for(const mode of variants) await trial('original-offset',200,mode,assignedTaskSearchEligibilitySQL,[people[0].id]);
        // Independently check boundary and oversized portfolios. Extra fixtures
        // are added only after the exact-original-seed plan has been captured.
        for (const count of [256,257,...(fixtureSize===10000?[10000]:[])]) await sql.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
          SELECT 'tasks',id,jsonb_build_object('id',id,'title','eligibility diagnostic boundary','status','TODO','stationId','gaza','assigneeId',$1::text),n,n,0,'fixture','fixture'
          FROM generate_series(1,$2::int) n CROSS JOIN LATERAL (SELECT $1::text || '-' || n AS id) names`,[count===10000?'other-fixture-user':'plan-local-'+count,count]);
        await sql.query('ANALYZE entities');
        for(const [population,person] of [[0,'plan-local-0'],[200,people[0].id],[256,'plan-local-256'],[257,'plan-local-257'],[fixtureSize===10000?10000:fixtureSize-10000,'other-fixture-user']] as const) {
          const countSql=compilePostgresStatement(`SELECT count(*)::int AS n ${selected}`);
          const count = (await sql.query(countSql.text,countSql.bind([person]))).rows[0].n;
          expect(count).toBe(population);
          for(const mode of variants) await trial('offset',population,mode,assignedTaskSearchEligibilitySQL,[person]);
          const first = compilePostgresStatement(keyPage);
          const anchorRow=(await sql.query(first.text,first.bind([person,1]))).rows[0];
          for(const limit of [8,16,32]) {
            await trial('first-'+limit,population,'default',keyPage,[person,limit]);
            if(anchorRow) await trial('cursor-'+limit,population,'default',cursorPage,[person,anchorRow.position,anchorRow.id,limit]);
          }
          const check=compilePostgresStatement(assignedTaskSearchEligibilitySQL);
          expect((await sql.query(check.text,check.bind([person]))).rowCount).toBe(population>256?1:0);
        }
        return;
      }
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
      if (productionServing) {
        const statement = compilePostgresStatement(assignedTaskSearchEligibilitySQL);
        const [result] = (await sql.query('EXPLAIN (FORMAT JSON) ' + statement.text, statement.bind([people[0].id]))).rows;
        expect(planUsesPrimaryAssignedTaskIndex(result?.['QUERY PLAN'])).toBe(true);
      }

      // Keep the original experimental arm intact. The separate production job
      // uses actual production config, the normal writer, and startup attestation.
      const productionEnv = { NODE_ENV:'production', DATA_DIR:config.dataDir,
        DATABASE_ENGINE:'postgresql', POSTGRES_URL:connectionString, POSTGRES_SCHEMA:schema,
        ALLOW_DEMO_IN_PRODUCTION:'true', COOKIE_SECURE:'false', RATE_LIMIT_PER_MINUTE:'100000',
        LOGIN_RATE_LIMIT_PER_15MIN:'1000', BACKUP_INTERVAL_HOURS:'0' };
      const incumbent = productionServing ? createApp(db, loadConfig(productionEnv)).app : fixture.app;
      const canonical = await listen(incumbent);
      listeners.push(canonical);
      const serving = productionServing ? loadConfig({ ...productionEnv, INDEXED_TASK_SEARCH_SERVING:'eligible' }) : undefined;
      // The deployed DB already has its persistent identity. Initialize this
      // disposable fixture explicitly before read-only serving attestation.
      if (serving) expect(db.dbId).toBeTruthy();
      const capability = serving ? await db.attestProductionTaskSearch(serving) : undefined;
      if (productionServing) {
        expect(serving?.experimentalAssignedTaskSearch).toBe(false);
        expect(capability).toBeDefined();
      }
      const configured = serving ? createApp(db, serving, { productionTaskSearch:capability }).app
        : createApp(db, { ...config, experimentalAssignedTaskSearch: true }).app;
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
      const servingProof = productionServing ? configured.locals.indexedTaskSearchMetrics() : undefined;
      if (productionServing) {
        // Every indexed request must actually use native answers, including
        // priming, warmup, the original gate and independent writer trial.
        expect(servingProof).toEqual({ nativeServed: ownerCount * (1 + warmupRounds + 2 * rounds),
          nativeUnavailable:0, canonical:0 });
      }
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
        seed, seedRevision, phases, servingMode: productionServing ? 'production' : 'experimental', servingProof,
        actors: actors.length, stations: stations.length, tasks: fixtureSize, indexMs, indexBytes,
        control, baseline, candidate, writeOverhead, warmUpMs, measuredMs, resources, indexPlan,
        verifiedSavedRows: saved.rowCount, verifiedWarmupRows: warmupIds.length, warmupRounds, gate,
      }));
      expect(baseline).toMatchObject({ matched: ownerCount * rounds, wrong: 0, unavailable: 0 });
      expect(candidate).toMatchObject({ matched: ownerCount * rounds, wrong: 0, unavailable: 0 });
      // Keep an attested version present throughout the rebuild and rollover.
      const verifyWhileChangingIndex = async (statement: string) => {
        const [, results] = await Promise.all([
          sql.query(statement),
          Promise.all(Array.from({ length: 8 }, () => search(indexed.baseUrl, actors[0], queries[1]))),
        ]);
        for (const result of results) expect(result).toMatchObject({ status: 200, hits: [sample.firstRare] });
      };
      await verifyWhileChangingIndex(assignedTaskSearchCandidateDDL(true, assignedTaskSearchReplacementIndexName));
      if (productionServing) {
        // Production requires the exact primary index even with a valid
        // replacement present. Maintenance must stop serving before rollover.
        await sql.query('DROP INDEX CONCURRENTLY ' + assignedTaskSearchIndexName);
        expect(await search(indexed.baseUrl, actors[0], queries[1])).toMatchObject({status:503,hits:undefined});
        await sql.query(assignedTaskSearchCandidateDDL(true));
      } else await verifyWhileChangingIndex('DROP INDEX CONCURRENTLY ' + assignedTaskSearchIndexName);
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
      if (productionServing) await sql.query('DROP INDEX ' + assignedTaskSearchIndexName);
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
    } finally {
      await Promise.all(listeners.map(server => server.close()));
      fixture.close();
      if (db.postgresSchema) await sql.query(`DROP SCHEMA IF EXISTS "${db.postgresSchema}" CASCADE`).catch(() => {});
      await sql.end();
    }
}
