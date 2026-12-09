import { Client } from 'pg';
import { expect, it } from 'vitest';
import { buildAuthContext } from '../../src/server/auth';
import type { NewsroomDatabase } from '../../src/server/db';
import { canRead } from '../../src/server/policy';
import { departmentWorkScope, departmentsOf } from '../../src/shared/departments';
import type { User } from '../../src/types';
import { assertOwnedCluster, fixtureOptIn } from './g03DomainGuard';

const keys = ['MADAR_G03_DOMAIN_URL','MADAR_G03_OWNER_NONCE','MADAR_G03_CLUSTER_DIR','MADAR_G03_DISK_ROOT'];
// Match the reviewed assigned-task candidate's numeric predicate; this fixture is not mounted.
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
const live = `deleted=0 AND ${falsy('deletedAt')}`;
const pool = `${live} AND ${falsy('assigneeId')} AND ${falsy('assignedToId')}`;
const select = (kind: 'owner'|'pool') => `SELECT id,position,data FROM candidate_tasks
  WHERE ${kind==='owner'?`${live} AND ${owner}`:`${pool} AND ${dept}`}=$1 ORDER BY position,id LIMIT $2`;

it.skipIf(keys.every(k=>process.env[k]===undefined))('PG19 supervisor seeks two candidate indexes and matches canonical visibility', async () => {
  const {url,nonce}=fixtureOptIn(process.env)!;
  await assertOwnedCluster(url,nonce);
  const pg=new Client({connectionString:url});
  await pg.connect();
  try {
    await pg.query(`BEGIN; SET LOCAL statement_timeout='5s';
      CREATE TEMP TABLE candidate_tasks(id text COLLATE "C" PRIMARY KEY,position float8 NOT NULL,deleted int NOT NULL,data text NOT NULL) ON COMMIT DROP;
      CREATE TEMP TABLE candidate_epoch(revision int NOT NULL) ON COMMIT DROP;
      INSERT INTO candidate_epoch VALUES(1);
      CREATE INDEX candidate_owner ON candidate_tasks((${owner}),position,id) WHERE ${live};
      CREATE INDEX candidate_pool ON candidate_tasks((${dept}),position,id) WHERE ${pool};
      INSERT INTO candidate_tasks SELECT 'foreign-'||g,g,0,
        jsonb_build_object('id','foreign-'||g,'assigneeId','stranger','departmentId','another-desk')::text FROM generate_series(1,10000) g;
      INSERT INTO candidate_tasks SELECT 'pool-'||g,g,0,
        jsonb_build_object('id','pool-'||g,'departmentId','another-desk')::text FROM generate_series(1,10000) g;`);
    const stations=[{id:'gaza',name:'غزة',linkedIds:[]},{id:'beirut',name:'بيروت',linkedIds:[]}];
    const settings={stations,departments:[{id:'desk',name:'غرفة',headUserId:'supervisor',stationIds:['gaza']},
      {id:'child',name:'قسم',parentId:'desk'}, {id:'another-desk',name:'قسم آخر'}],
      moduleAccess:{tasks:{mode:'everyone',scopes:[{stationId:'beirut',mode:'disabled'}]}}};
    const user=(id:string,departmentId:string,stationId:string)=>({ id, role:'JOURNALIST',fullName:id,departmentId,stationId,isActive:true,
      customPermissions:['tasks.view','!work.assigned_only','!tasks.create_assign'] } as unknown as User);
    const head=user('supervisor','another-desk','gaza');
    const users=[head,user('teammate','child','gaza'),user('wrong-member','child','beirut'),user('stranger','another-desk','gaza')];
    const lookup=(c:string,id:string)=>c==='settings'?settings:c==='users'?users.find(u=>u.id===id):undefined;
    const auth=buildAuthContext({
      getRow:(c:string,id:string)=>({d:lookup(c,id)}),
      listCollection:(c:string)=>c==='users'?users.map(u=>({id:u.id,d:u})):[],
    } as unknown as NewsroomDatabase,head,'fixture');
    const team=[...new Set([head.id,...auth.departmentTaskMembers!()!])];
    const departments=departmentWorkScope(head.id, departmentsOf(settings)).led.map(d=>d.id);
    expect(team).toEqual(['supervisor','teammate']);
    expect(departments).toEqual(['desk','child']);
    const cases:Array<[string,Record<string,unknown>,number?]>=[
      ['a-own',{assigneeId:'supervisor',departmentId:'another-desk'}],
      ['b-team',{assignedToId:'teammate'}], ['c-pool',{departmentId:'child',assigneeId:false,assignedToId:''}],
      ['d-own-wrong',{assigneeId:'supervisor',stationId:'beirut'}],
      ['e-team-wrong',{assigneeId:'teammate',ownerStationId:'beirut'}],
      ['f-nonmember',{assigneeId:'wrong-member',departmentId:'desk'}],
      ['g-other-pool',{departmentId:'another-desk'}],
      ['h-malformed',{assigneeId:{},assignedToId:'teammate',departmentId:'desk'}],
      ['i-shadowed',{assigneeId:'stranger',assignedToId:'teammate',departmentId:'desk'}],
      ['j-trash',{assigneeId:'supervisor',deletedAt:'yesterday'}],
      ['k-tombstone',{assigneeId:'supervisor'},1],
      ['l-false-trash',{assigneeId:'supervisor',deletedAt:0}],
      ['m-explicit-override',{assigneeId:'teammate',stationId:'gaza',ownerStationId:'beirut'}],
    ];
    for (const [id,data,deleted=0] of cases) await pg.query('INSERT INTO candidate_tasks VALUES($1,0,$2,$3)',[id,deleted,JSON.stringify({...data,id})]);
    await pg.query('ANALYZE candidate_tasks');
    for (const [kind,key] of [['owner','teammate'],['pool','child']] as const) {
      const plan=(await pg.query('EXPLAIN (ANALYZE,BUFFERS,TIMING OFF) '+select(kind),[key,257])).rows.flatMap(r=>r['QUERY PLAN']).join('\n');
      expect(plan).toContain('Index Scan using candidate_'+kind);
      expect(plan).not.toMatch(/Seq Scan|Rows Removed by Filter/);
      console.log('PG19 supervisor '+kind+' '+plan.split('\n').filter(line=>!line.includes('Index Cond')).join('\n'));
    }
    const epoch=async()=>(await pg.query<{revision:number}>('SELECT revision FROM candidate_epoch')).rows[0].revision;
    const collect=async(afterRead?:()=>Promise<unknown>)=>{
      const start=await epoch();
      const rows:Array<{id:string;position:number;data:string}>=[];
      for (const [kind,scope] of [['owner',team],['pool',departments]] as const) {
        for (const key of scope) {
          rows.push(...(await pg.query<{id:string;position:number;data:string}>(select(kind),[key,257-rows.length])).rows);
          if(rows.length>256)return {kind:'unavailable'};
        }
      }
      await afterRead?.();
      if(await epoch()!==start)return {kind:'unavailable'};
      const hit=rows.sort((a,b)=>a.position-b.position||Buffer.compare(Buffer.from(a.id),Buffer.from(b.id)))
        .filter(row=>canRead(auth,'tasks',JSON.parse(row.data),lookup)).map(row=>row.id);
      return {kind:'complete',hit};
    };
    const baseline=(await pg.query('SELECT id,data FROM candidate_tasks WHERE deleted=0 ORDER BY position,id')).rows
      .filter(({data})=>{ const task=JSON.parse(data); return !task.deletedAt&&canRead(auth,'tasks',task,lookup); }).map(r=>r.id);
    expect(baseline).toEqual(['a-own','b-team','c-pool','l-false-trash','m-explicit-override']);
    expect(await collect()).toEqual({kind:'complete',hit:baseline});
    expect(await collect(()=>pg.query('UPDATE candidate_epoch SET revision=revision+1'))).toEqual({kind:'unavailable'});
    await pg.query(`INSERT INTO candidate_tasks SELECT 'too-big-'||g,g,0,
      jsonb_build_object('id','too-big-'||g,'assigneeId','teammate')::text FROM generate_series(1,257) g`);
    expect(await collect()).toEqual({kind:'unavailable'});
  } finally { try { await pg.query('ROLLBACK'); } finally { await pg.end(); } }
}, 30000);
