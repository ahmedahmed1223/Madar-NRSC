import { Client } from 'pg';
import { expect, it } from 'vitest';
import { compilePostgresStatement } from '../../src/server/postgres/statements';
import { readSupervisorTaskCohort } from '../../src/server/postgres/supervisorTaskQueryPlan';
import { assertOwnedCluster, fixtureOptIn } from './g03DomainGuard';

const keys = ['MADAR_G03_DOMAIN_URL','MADAR_G03_OWNER_NONCE','MADAR_G03_CLUSTER_DIR','MADAR_G03_DISK_ROOT'];
// Independent fixture DDL copied from the existing supervisor index proof, with collection predicate.
const zeroBoundary = (5n ** 1075n).toString().padStart(1075, '0');
const falsy = (f: 'assigneeId'|'assignedToId'|'deletedAt') => `(CASE jsonb_typeof(data::jsonb->'${f}')
  WHEN 'number' THEN abs((data::jsonb->>'${f}')::numeric)<=0.${zeroBoundary}
  WHEN 'string' THEN data::jsonb->>'${f}'=''
  WHEN 'boolean' THEN data::jsonb->>'${f}'='false'
  WHEN 'null' THEN TRUE ELSE data::jsonb->'${f}' IS NULL END)`;
const owner = `(CASE WHEN ${falsy('assigneeId')} THEN
  CASE WHEN jsonb_typeof(data::jsonb->'assignedToId')='string' THEN data::jsonb->>'assignedToId' END
  WHEN jsonb_typeof(data::jsonb->'assigneeId')='string' THEN data::jsonb->>'assigneeId' END) COLLATE "C"`;
const dept = `(CASE WHEN jsonb_typeof(data::jsonb->'departmentId')='string' THEN data::jsonb->>'departmentId' END) COLLATE "C"`;
const live = `collection='tasks' AND deleted=0 AND ${falsy('deletedAt')}`;
const pool = `${live} AND ${falsy('assigneeId')} AND ${falsy('assignedToId')}`;

it.skipIf(keys.every(k=>process.env[k]===undefined))('checks exact projected supervisor SQL, overlapping keys and real disposable PG19 index plans', async () => {
  const {url,nonce}=fixtureOptIn(process.env)!;
  await assertOwnedCluster(url,nonce);
  const pg=new Client({connectionString:url});
  await pg.connect();
  try {
    await pg.query(`BEGIN; SET LOCAL statement_timeout='4s';
      CREATE TEMP TABLE entities(collection text COLLATE "C" NOT NULL,id text COLLATE "C" NOT NULL,
        position float8 NOT NULL,deleted smallint NOT NULL,data text COLLATE "C" NOT NULL,
        PRIMARY KEY(collection,id)) ON COMMIT DROP;
      CREATE INDEX g03_exact_owner ON entities((${owner}),position,id) WHERE ${live};
      CREATE INDEX g03_exact_pool ON entities((${dept}),position,id) WHERE ${pool};
      INSERT INTO entities SELECT 'tasks','owner-pad-'||g,g,0,
        jsonb_build_object('assigneeId','foreign')::text FROM generate_series(1,10000) g;
      INSERT INTO entities SELECT 'tasks','pool-pad-'||g,g,0,
        jsonb_build_object('departmentId','foreign')::text FROM generate_series(1,10000) g;`);
    const add=(id:string,payload:string,position=0,deleted=0,collection='tasks')=>pg.query(
      'INSERT INTO entities VALUES($1,$2,$3,$4,$5)',[collection,id,position,deleted,payload]);
    await add('a-own','{"id":"a-own","assigneeId":"head","departmentId":"elsewhere","title":"مُهِمّة","description":"not-projected"}');
    await add('b-member','{"id":"b-member","assigneeId":1e-700,"assignedToId":"desk","departmentId":"desk","title":"متابعة"}',1);
    await add('c-pool','{"id":"c-pool","assigneeId":false,"assignedToId":"","departmentId":"desk","title":"إعداد"}',1);
    await add('d-malformed','{"id":"d-malformed","assigneeId":{},"assignedToId":"desk","departmentId":"desk"}');
    await add('e-shadow','{"id":"e-shadow","assigneeId":"foreign","assignedToId":"desk","departmentId":"desk"}');
    await add('f-nonzero','{"id":"f-nonzero","assigneeId":1e-323,"departmentId":"desk"}');
    await add('g-trash','{"id":"g-trash","assigneeId":"head","deletedAt":"yesterday"}');
    await add('h-tombstone','{"id":"h-tombstone","assigneeId":"head"}',0,1);
    await add('i-other-collection','{"id":"i-other-collection","assigneeId":"head"}',0,0,'stories');
    await pg.query('ANALYZE entities');

    const plans: string[]=[];
    const counts: number[]=[];
    const result=await readSupervisorTaskCohort({async all<T>(sql:string,...args:unknown[]) {
      const exact=compilePostgresStatement(sql);
      const bound=exact.bind(args);
      const explain=await pg.query('EXPLAIN (ANALYZE,BUFFERS,TIMING OFF) '+exact.text,bound);
      plans.push(explain.rows.map(r=>r['QUERY PLAN']).join('\n'));
      const got=await pg.query(exact.text,bound);
      counts.push(got.rows.length);
      return got.rows as T[];
    }}, {ownerIds:['head','desk'],unassignedDepartmentIds:['desk']});
    expect(result.kind).toBe('complete');
    if (result.kind!=='complete') throw Error('complete fixture cohort required');
    expect(result.rows.map(row=>row.id)).toEqual(['a-own','b-member','c-pool']);
    expect(result.rows.map(row=>JSON.parse(row.task).title)).toEqual(['مُهِمّة','متابعة','إعداد']);
    expect(result.rows.some(row=>Object.hasOwn(JSON.parse(row.task),'description'))).toBe(false);
    expect(counts).toEqual([1,1,1]);
    expect(plans[0]).toMatch(/Index Scan using g03_exact_owner/);
    expect(plans[1]).toMatch(/Index Scan using g03_exact_owner/);
    expect(plans[2]).toMatch(/Index Scan using g03_exact_pool/);
    for (const plan of plans) {
      expect(plan).not.toMatch(/Seq Scan|Rows Removed by Filter/);
      console.log(plan.split('\n').filter(line=>!line.includes('Index Cond')).join('\n'));
    }
  } finally { try { await pg.query('ROLLBACK'); } finally { await pg.end(); } }
},20000);
