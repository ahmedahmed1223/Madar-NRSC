import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { currentBusinessActor } from '../../src/server/auth';
import { PostgresReadPool } from '../../src/server/postgres/readPool';
import { releaseTaskLauncherSearch, type LauncherStamp } from '../../src/server/taskLauncherReadFence';
import { createTestServer, loginAgent } from '../helpers';
import { assertOwnedCluster, fixtureOptIn } from './g03DomainGuard';

const keys = ['MADAR_G03_DOMAIN_URL', 'MADAR_G03_OWNER_NONCE', 'MADAR_G03_CLUSTER_DIR', 'MADAR_G03_DISK_ROOT'];

// Fixture-only authority read. One statement binds source, revision, session, user and credentials
// in the current SQL snapshot. The test app uses only its existing login/auth routes.
const authority = `SELECT current_schema() AS schema,current_database() AS database,
  current_setting('data_directory') AS directory,
  current_setting('server_version_num')::integer AS version,
  identity.value AS db_id, revision.value AS rev,
  session.id AS session_id, session.user_id, session.expires_at,
  credential.must_change_password, actor.data AS actor,
  (extract(epoch FROM clock_timestamp())*1000)::double precision AS now_ms
  FROM meta AS identity JOIN meta AS revision ON revision.key='rev'
  JOIN sessions AS session ON session.id=$1 AND session.user_id=$2
  JOIN user_credentials AS credential ON credential.user_id=session.user_id
  JOIN entities AS actor ON actor.collection='users' AND actor.id=session.user_id AND actor.deleted=0
  WHERE identity.key='db_id' AND identity.value=$3`;
type Authority = {
  schema: string; database: string; directory: string; version: number; db_id: string; rev: string;
  session_id: string; user_id: string; expires_at: string; must_change_password: number; actor: unknown; now_ms: number;
};

function witness(row: Authority | undefined, source: {schema:string;directory:string;generation:number}): LauncherStamp | undefined {
  if (!row || row.schema!==source.schema || row.database!=='postgres' || row.directory!==source.directory ||
      Math.trunc(row.version/10000)!==19 || row.must_change_password!==0) return undefined;
  const actor=(typeof row.actor === 'string' ? JSON.parse(row.actor) : row.actor) as {id?:unknown;isActive?:unknown;deletedAt?:unknown;stationId?:unknown};
  const expiresAtMs=Date.parse(row.expires_at);
  if (actor.id!==row.user_id || actor.isActive!==true || actor.deletedAt || typeof actor.stationId!=='string' ||
      !Number.isFinite(expiresAtMs) || new Date(expiresAtMs).toISOString()!==row.expires_at ||
      !Number.isFinite(row.now_ms) || expiresAtMs<=row.now_ms) return undefined;
  return {schema:row.schema,databaseId:row.db_id,generation:source.generation,revision:row.rev,
    userId:row.user_id,sessionId:row.session_id,stationId:actor.stationId,expiresAtMs,active:true,
    credentialPresent:true,mustChangePassword:false};
}

function heldBarrier() {
  let open!: () => void;
  const promise=new Promise<void>(resolve=>{open=resolve;});
  return {open,promise};
}

it.skipIf(keys.every(k=>process.env[k]===undefined))('PG19 binds an authenticated actor in its read snapshot and detects current same-revision revocation', async () => {
  const {url,nonce}=fixtureOptIn(process.env)!;
  await assertOwnedCluster(url,nonce);
  vi.stubEnv('POSTGRES_TEST_URL',url);
  const fixture=await createTestServer({DATABASE_ENGINE:'postgresql'});
  const {app,db}=fixture;
  const schema=db.postgresSchema!;
  const source={schema,directory:process.env.MADAR_G03_CLUSTER_DIR!,generation:db.generation};
  const writer=new Client({connectionString:url});
  const reader=new PostgresReadPool(url,schema,1);
  const entered=heldBarrier(),hold=heldBarrier();
  let held:Promise<Array<LauncherStamp | undefined>> | undefined;
  try {
    expect(schema).toMatch(/^madar_test_[a-f0-9]{12}$/);
    await writer.connect();
    await writer.query(`SET search_path TO "${schema}"; SET statement_timeout='2s'`);
    const reporter=db.listCollection('users').find(row=>row.d.email==='reporter@akhbar.tv')!;
    const stationId='gaza';
    db.writeRow('users',reporter.id,{...reporter.d,stationId},reporter.p,null);
    const agent=await loginAgent(app,'reporter@akhbar.tv');
    const userId=(await agent.get('/api/v1/auth/me').expect(200)).body.user.id as string;
    const sessionId=(await writer.query<{id:string}>('SELECT id FROM sessions WHERE user_id=$1',[userId])).rows[0].id;
    // The canonical data bootstrap provisions the ID of a fresh test installation.
    const databaseId=(await agent.get('/api/v1/data').expect(200)).body.dbId as string;
    expect(databaseId).toEqual(expect.any(String));
    expect(db.getMeta('db_id')).toBe(databaseId);
    const bound={schema,databaseId,generation:db.generation,userId,sessionId,stationId};
    const args=[sessionId,userId,databaseId];
    const sql=authority.replace(/\$[123]/g,'?');
    const current=async()=>witness((await writer.query<Authority>(authority,args)).rows[0],source);
    const snapshot=()=>reader.read(async s=>witness((await s.all<Authority>(sql,...args))[0],source),1000);
    expect(currentBusinessActor(db,{userId,sessionId})?.user.id).toBe(userId);
    expect((await writer.query(authority,[sessionId,'another-fixture-actor',databaseId])).rowCount).toBe(0);
    expect((await writer.query(authority,[sessionId,userId,'another-fixture-database'])).rowCount).toBe(0);
    const original=await snapshot();
    expect(original).toMatchObject(bound);
    expect(await current()).toEqual(original);
    const complete=(stamp:LauncherStamp)=>({kind:'complete' as const,hits:[],stamp});
    expect(releaseTaskLauncherSearch(bound,complete(original!),complete(original!),await current(),Date.now(),true))
      .toEqual({kind:'complete',hits:[]});

    const second=await snapshot();
    expect(second).toEqual(original);
    // Changing actor scope through an external writer can leave the revision unchanged.
    const setStation=async (value:string)=>{
      const moved=await writer.query(
        "UPDATE entities SET data=jsonb_set(data::jsonb, '{stationId}', to_jsonb($2::text)) WHERE collection='users' AND id=$1",
        [userId,value]);
      expect(moved.rowCount).toBe(1);
    };
    await setStation('beirut');
    const moved=await current();
    expect(moved).toMatchObject({...bound,stationId:'beirut',revision:original!.revision});
    const priorHit={id:'authority-probe-task',title:'متابعة الخبر',status:'TODO' as const,assignee:'مراسل'};
    const withHit=(stamp:LauncherStamp)=>({kind:'complete' as const,stamp,hits:[priorHit]});
    expect(releaseTaskLauncherSearch(bound,withHit(original!),withHit(second!),moved,Date.now(),true))
      .toEqual({kind:'unavailable'});
    await setStation('');
    const stationless=await current();
    expect(stationless).toMatchObject({stationId:'',revision:original!.revision});
    expect(releaseTaskLauncherSearch(bound,withHit(original!),withHit(second!),stationless,Date.now(),true))
      .toEqual({kind:'unavailable'});
    await setStation(stationId);
    expect(await current()).toEqual(original);

    held=reader.read(async s=>{
      const first=witness((await s.all<Authority>(sql,...args))[0],source);
      entered.open();
      await hold.promise;
      return [first,witness((await s.all<Authority>(sql,...args))[0],source)];
    },3000);
    await Promise.race([entered.promise,held.then(()=>{throw Error('snapshot exited early');})]);
    const rev=(await writer.query<{value:string}>("SELECT value FROM meta WHERE key='rev'")).rows[0].value;
    expect((await writer.query('UPDATE user_credentials SET must_change_password=1 WHERE user_id=$1',[userId])).rowCount).toBe(1);
    expect((await writer.query<{value:string}>("SELECT value FROM meta WHERE key='rev'")).rows[0].value).toBe(rev);
    hold.open();
    expect(await held).toEqual([original,original]);
    expect(await current()).toBeUndefined();
    expect(releaseTaskLauncherSearch(bound,complete(original!),complete(original!),await current(),Date.now(),true))
      .toEqual({kind:'unavailable'});
    expect(currentBusinessActor(db,{userId,sessionId})).toBeNull();

    await writer.query('UPDATE user_credentials SET must_change_password=0 WHERE user_id=$1',[userId]);
    expect(await snapshot()).toEqual(original);
    expect((await writer.query('DELETE FROM sessions WHERE id=$1',[sessionId])).rowCount).toBe(1);
    expect((await writer.query<{value:string}>("SELECT value FROM meta WHERE key='rev'")).rows[0].value).toBe(rev);
    expect(await current()).toBeUndefined();
    expect(await snapshot()).toBeUndefined();
  } finally {
    hold.open();
    await Promise.allSettled([held]);
    await reader.close();
    fixture.close();
    try { if (/^madar_test_[a-f0-9]{12}$/.test(schema)) await writer.query('DROP SCHEMA IF EXISTS "'+schema+'" CASCADE'); }
    finally { await writer.end(); vi.unstubAllEnvs(); }
  }
},20000);
