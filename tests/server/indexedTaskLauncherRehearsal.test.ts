import { Client } from 'pg';
import { expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { hashPassword } from '../../src/server/auth';
import { loadConfig } from '../../src/server/config';
import { assignedTaskSearchCandidateDDL, assignedTaskSearchIndexName } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { createTestServer, DEMO_PASSWORD, listen } from '../helpers';

const searchRoute = '/api/v1/data/task-launcher-search';
const headers = { 'X-NRCS-Client': 'web', 'Content-Type': 'application/json' };
const queries = ['متابعة الخبر', 'علامة نادرة', 'عبارة بلا نتيجة'];
const ownerCount = 50;
const fixtureSize = 10_000;

function distribution(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (p: number) => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(1));
  return { n: sorted.length, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) };
}

it.skipIf(process.env.MADAR_SEARCH_REHEARSAL !== '1')(
  'compares PostgreSQL indexed HTTP search for 50 distinct accounts with canonical search and concurrent saves',
  async () => {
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
          'assigneeId', 'search-rehearsal-' || owner_idx,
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
      async function save(phase: string, index: number) {
        const id = 'search-save-' + phase + '-' + index;
        const start = performance.now();
        const res = await fetch(canonical.baseUrl + '/api/v1/data/sync', {
          method: 'POST', headers: { ...headers, Cookie: writer },
          body: JSON.stringify({ ops: [{ c: 'tasks', id, op: 'upsert',
            d: { id, title: 'تكليف اختبار الحفظ', stationId: 'gaza', status: 'TODO', priority: 'NORMAL' },
          }] }),
        });
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(body.results[0].ok).toBe(true);
        return performance.now() - start;
      }

      const references = await Promise.all(queries.map(async (query, i) => {
        const results = [];
        for (const actor of actors) {
          const result = await search(canonical.baseUrl, actor, query);
          expect(result.status).toBe(200);
          expect(result.hits.length > 0).toBe(i < 2);
          results.push(result.hits);
        }
        return results;
      }));
      const prime = await search(indexed.baseUrl, actors[0], queries[1]);
      expect(prime).toMatchObject({ status: 200, hits: references[1][0] });
      await save('prime', 0);
      const saveOnly: number[] = [];
      for (let round = 0; round < 12; round++) saveOnly.push(await save('save-only', round));
      async function mixed(phase: string, url: string) {
        const reads: number[] = [];
        const writes: number[] = [];
        let matched = 0;
        let wrong = 0;
        let unavailable = 0;
        for (let round = 0; round < 12; round++) {
          const queryIndex = round % queries.length;
          await Promise.all([
            ...actors.map(async (actor, i) => {
              const result = await search(url, actor, queries[queryIndex]);
              reads.push(result.ms);
              if (result.status !== 200) unavailable++;
              else if (JSON.stringify(result.hits) !== JSON.stringify(references[queryIndex][i])) wrong++;
              else matched++;
            }),
            save(phase, round).then(ms => { writes.push(ms); }),
          ]);
        }
        return { search: distribution(reads), save: distribution(writes), matched, wrong, unavailable };
      }
      const baseline = await mixed('incumbent', canonical.baseUrl);
      const candidate = await mixed('indexed', indexed.baseUrl);
      const control = distribution(saveOnly);
      const writeOverhead = Math.round(1000 * (candidate.save.p95 / control.p95 - 1)) / 10;
      const gate = candidate.search.p95 < 500 && candidate.search.p99 < 1000 && writeOverhead <= 10 &&
        candidate.wrong === 0 && candidate.unavailable === 0;
      console.log('Indexed search rehearsal:', JSON.stringify({
        actors: actors.length, stations: stations.length, tasks: fixtureSize, indexMs, indexBytes,
        control, baseline, candidate, writeOverhead, gate,
      }));
      expect(baseline).toMatchObject({ matched: 600, wrong: 0, unavailable: 0 });
      expect(candidate.wrong).toBe(0);
      // Changing ownership is observable on the next authorized read.
      const hit = references[1][0][0];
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
      await sql.query('DROP INDEX ' + assignedTaskSearchIndexName);
      expect(await search(indexed.baseUrl, actors[2], queries[0])).toMatchObject({ status: 503, hits: undefined });
      expect((await search(canonical.baseUrl, actors[2], queries[0])).hits).toEqual(references[0][2]);
      if (process.env.MADAR_SEARCH_ENFORCE_BUDGET === '1') expect(gate).toBe(true);
    } finally {
      await Promise.all(listeners.map(server => server.close()));
      fixture.close();
      if (db.postgresSchema) await sql.query(`DROP SCHEMA IF EXISTS "${db.postgresSchema}" CASCADE`).catch(() => {});
      await sql.end();
    }
  },
  180_000,
);
