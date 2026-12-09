import { createServer } from 'node:http';
import { randomBytes,randomUUID } from 'node:crypto';
import { readFile,realpath,stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename,join } from 'node:path';
import request from 'supertest';
import { expect,it,vi } from 'vitest';
import { createApp } from '../../src/server/app';
import { loadConfig } from '../../src/server/config';
import { NewsroomDatabase } from '../../src/server/db';
import { PostgresDatabase } from '../../src/server/postgres/driver';
import { initializePostgresSchema } from '../../src/server/postgres/schema';
import { seedDatabase } from '../../src/server/seed';
import { DEMO_PASSWORD,loginAgent } from '../helpers';

const ROOT = process.env.MADAR_ACADEMY_OWNED_ROOT;
const web = {'X-NRCS-Client':'web'};
const east='academy-pg-east', west='academy-pg-west';
const handovers='/api/v1/shift-handovers';
const handoverId='academy-pg-handover';
const target=handovers+'/'+handoverId;
const ack=target+'/acknowledge';
const offers=target+'/transfer-offers';
const taskId='academy-pg-field-assignment';
const post=(agent:request.Agent,url:string,body:object)=>agent.post(url).set(web).send(body);

it.runIf(ROOT!==undefined)('restores one PostgreSQL training acknowledgement and explicit task transfer without expanding station permissions',async()=>{
  const root=ROOT!;
  const secretFile=join(root,'secret');
  if(!/^academypg\.[a-zA-Z0-9]{6}$/.test(basename(root))||await realpath(root)!==root||
    await realpath(tmpdir())!==root||((await stat(root)).mode&0o077)||await realpath(secretFile)!==secretFile||
    ((await stat(secretFile)).mode&0o077)||Object.keys(process.env).some(key=>key.startsWith('PG')||key==='POSTGRES_TEST_URL'||key==='POSTGRES_URL'))
    throw new Error('Owned Academy fixture not attested');
  const password=(await readFile(secretFile,'utf8')).trim();
  if(!/^[a-f0-9]{64}$/.test(password))throw new Error('Expected ephemeral fixture credential');
  const url='postgresql://academy_witness:'+password+'@127.0.0.1:56637/postgres?sslmode=disable';
  const schema='madar_test_'+randomBytes(6).toString('hex'), installation=randomUUID();
  const witness=new PostgresDatabase(url,{schema});
  try {
    const identity=witness.query<{db:string;actor:string;ip:string;port:number;dir:string;version:number}>(`
      SELECT current_database() AS db, current_user AS actor, inet_server_addr()::text AS ip,
        inet_server_port() AS port, current_setting('data_directory') AS dir,
        current_setting('server_version_num')::int AS version`).rows[0];
    if(!identity||identity.db!=='postgres'||identity.actor!=='academy_witness'||identity.ip!=='127.0.0.1/32'||
      identity.port!==56637||identity.dir!==join(root,'db')||identity.version<190000||identity.version>=200000)
      throw new Error('Wrong physical Academy database');
    initializePostgresSchema(witness);
    witness.query("INSERT INTO meta (key,value) VALUES ('db_id',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[installation]);
  } finally { witness.close(); }
  const dir=join(root,'academy-data');
  const config=loadConfig({NODE_ENV:'test',DATA_DIR:dir,DATABASE_ENGINE:'postgresql',POSTGRES_URL:url,POSTGRES_SCHEMA:schema,
    SEED_DEMO_DATA:'true',DEMO_USER_PASSWORD:DEMO_PASSWORD,COOKIE_SECURE:'false',
    WIRE_POLL_MINUTES:'0',NOTIFY_DELIVERY_SECONDS:'0',STORAGE_SYNC_SECONDS:'0',BACKUP_INTERVAL_HOURS:'0'});
  const db=new NewsroomDatabase(dir,{engine:'postgresql',schema},url,installation,config.database.storedSecrets);
  const outbound=vi.fn(()=>{throw new Error('External request not part of training');});
  vi.stubGlobal('fetch',outbound);
  let transport:ReturnType<typeof createServer>|undefined;
  try {
    await seedDatabase(db,config);
    // The PostgreSQL dispatcher executes in another thread, so use a real UTC roster window.
    const now=Date.now();
    const rosterStart=new Date(now-30*60_000).toISOString();
    const rosterEnd=new Date(now+60*60_000).toISOString();
    const day=rosterStart.slice(0,10);
    vi.stubEnv('MADAR_HANDOVER_TASK_TRANSFER','1');
    const {app}=createApp(db,config);
    const settings=db.getRow('settings','singleton')!;
    db.writeRow('settings',settings.id,{...settings.d,organizationName:'مدار | أكاديمية تجريبية',defaultTimezone:'UTC',
      stations:[{id:'gaza',name:'مركز التدريب',isMain:true},{id:east,name:'الشرق',linkedIds:[]},{id:west,name:'الغرب',linkedIds:[]}],
      moduleAccess:{...settings.d.moduleAccess,tasks:{mode:'everyone',scopes:[
        {stationId:east,mode:'selected',audiences:[{userIds:['usr-1','usr-2','usr-3','usr-6']}]},
        {stationId:west,mode:'selected',audiences:[{userIds:['usr-1','usr-4']}]},
      ]}}},settings.p,null);
    const template=db.getRow('roles','role-editor')!.d;
    const role=(id:string,permissions:string[])=>db.writeRow('roles',id,{...template,id,roleCode:id,nameAr:id,
      isSystemRole:false,permissions,screens:undefined},100,null);
    role('academy-pg-author',['tasks.view','handover.view','handover.publish']);
    role('academy-pg-reader',['tasks.view','handover.view']);
    role('academy-pg-supervisor',['tasks.view','tasks.create_assign','handover.view','handover.manage']);
    for(const [id,stationId,customRoleId] of [
      ['usr-2',east,'academy-pg-supervisor'],['usr-3',east,'academy-pg-author'],['usr-6',east,'academy-pg-reader'],['usr-4',west,'academy-pg-reader'],
    ]){
      const employee=db.getRow('users',id)!;
      db.writeRow('users',id,{...employee.d,stationId,customRoleId,customPermissions:[],departmentId:'newsroom'},employee.p,null);
    }
    db.writeRow('roster','academy-pg-incoming',{id:'academy-pg-incoming',departmentId:'newsroom',userId:'usr-6',
      date:day,shift:'EVENING',startTime:rosterStart.slice(11,16),endTime:rosterEnd.slice(11,16)},0,null);
    const [admin,supervisor,author,recipient,outsider]=await Promise.all([
      loginAgent(app,'admin@akhbar.tv'),loginAgent(app,'editor@akhbar.tv'),loginAgent(app,'journalist@akhbar.tv'),
      loginAgent(app,'reporter@akhbar.tv'),loginAgent(app,'producer@akhbar.tv'),
    ]);
    const air=()=>[...db.listCollection('onAir'),...db.listCollection('offlineAirSessions'),...db.listCollection('broadcastState')];
    const airBefore=air();
    const mark=db.dbId;
    const assignment={id:taskId,title:'مهمة ميدانية للتدريب',stationId:east,departmentId:'newsroom',
      assigneeId:'usr-3',status:'TODO',priority:'MEDIUM'};
    const assigned=await post(supervisor,'/api/v1/data/sync',{ops:[{c:'tasks',id:taskId,op:'upsert',d:assignment}]}).expect(200);
    expect(assigned.body.results[0]).toMatchObject({ok:true,row:{d:assignment}});
    const initialTask=db.getRow('tasks',taskId)!;
    const draft=(await post(author,handovers,{id:handoverId,schemaVersion:1,departmentId:'newsroom',sourceDate:day,sourceShift:'MORNING',
      recipientDate:day,recipientShift:'EVENING',title:'تسليم اختبار الاستعادة',note:'معلومات تدريب مصطنعة',references:[{collection:'tasks',id:taskId,note:'تابع المهمة'}]}).expect(200)).body.row;
    await post(author,target+'/publish',{baseV:draft.v}).expect(200);
    await recipient.get(target).expect(200);
    await post(outsider,ack,{note:''}).expect(403);
    const receipts=()=>db.listCollection('handoverReceipts').filter(row=>row.d.publicationId===handoverId);
    expect(receipts()).toHaveLength(0);
    let disconnected=false;
    transport=createServer((req,res)=>{
      if(req.method==='POST'&&req.url===ack){
        const writeHead=res.writeHead.bind(res);
        res.writeHead=((...args:Parameters<typeof res.writeHead>)=>{
          if(args[0]===200&&!res.headersSent&&receipts().length===1){
            disconnected=true;
            return res.destroy();
          }
          return writeHead(...args);
        }) as typeof res.writeHead;
      }
      app(req,res);
    });
    const socket=transport;
    await new Promise<void>((resolve,reject)=>socket.once('error',reject).listen(0,'127.0.0.1',resolve));
    const onSocket=request.agent(socket);
    await post(onSocket,'/api/v1/auth/login',{email:'reporter@akhbar.tv',password:DEMO_PASSWORD}).expect(200);
    await expect(post(onSocket,ack,{note:'إقرار تدريبي واحد'}).then(response=>response.status))
      .rejects.toMatchObject({code:'ECONNRESET'});
    expect(disconnected).toBe(true);
    expect(receipts()).toHaveLength(1);
    const accepted=receipts()[0];
    expect(accepted.d).toMatchObject({publicationId:handoverId,userId:'usr-6',note:'إقرار تدريبي واحد'});

    // Acknowledging a handover is not consent to transfer the assignment.
    expect(db.getRow('tasks',taskId)).toEqual(initialTask);
    const offerBody={taskId,expectedTaskVersion:initialTask.v,recipientId:'usr-6',
      requestId:'academy-pg-transfer-01',expiresAt:new Date(now+15*60_000).toISOString()};
    await post(recipient,offers,offerBody).expect(404);
    const offerResult=await post(supervisor,offers,offerBody);
    expect(offerResult.status,JSON.stringify(offerResult.body)).toBe(201);
    const offer=offerResult.body.data;
    const offerPath=offers+'/'+offer.id;
    const acceptPath=offerPath+'/accept';
    await outsider.get(offerPath).expect(404);
    await post(outsider,acceptPath,{}).expect(404);
    expect(db.getRow('tasks',taskId)).toEqual(initialTask);
    const transfer=(await post(recipient,acceptPath,{}).expect(200)).body.data;
    const transferredTask=db.getRow('tasks',taskId)!;
    expect(transfer).toMatchObject({taskId,acceptedByUserId:'usr-6',taskVersion:transferredTask.v});
    expect(transferredTask.v).toBeGreaterThan(initialTask.v);
    expect(transferredTask.d).toMatchObject({...assignment,assigneeId:'usr-6'});
    const transferAudits=()=>db.listCollection('auditLogs').filter(row=>
      row.d.actionType==='HANDOVER_TASK_TRANSFER_ACCEPTED'&&row.d.targetId===taskId);
    const transferAudit=transferAudits();
    expect(transferAudit).toHaveLength(1);
    expect(transferAudit[0].d).toMatchObject({userId:'usr-6',targetEntity:'tasks'});

    const backup=await db.createBackup();
    const backupPath=join(db.backupsDir,backup.fileName), originalBytes=await readFile(backupPath);
    const preflight=(await post(admin,'/api/v1/db/backups/rehearse',{fileName:backup.fileName}).expect(200)).body.data;
    expect(preflight).toMatchObject({compatible:true,sha256:expect.stringMatching(/^[0-9a-f]{64}$/)});
    const marker='academy-pg-after-snapshot';
    expect((await post(admin,'/api/v1/data/sync',{ops:[{c:'tasks',id:marker,op:'upsert',
      d:{id:marker,title:'علامة تدريب بعد النسخة',stationId:east,assigneeId:'usr-6',status:'TODO',priority:'MEDIUM'}}]}).expect(200))
      .body.results[0]).toMatchObject({ok:true});
    expect(db.getRow('tasks',marker)).not.toBeNull();
    const laterTitle='تعديل بعد النسخة يجب ألا يبقى';
    const laterEdit=await post(supervisor,'/api/v1/data/sync',{ops:[{c:'tasks',id:taskId,op:'upsert',
      baseV:transferredTask.v,d:{...transferredTask.d,title:laterTitle}}]}).expect(200);
    expect(laterEdit.body.results[0]).toMatchObject({ok:true,row:{d:{title:laterTitle}}});

    const restore='/api/v1/db/backups/restore', fileName=backup.fileName;
    await post(outsider,restore,{fileName,localAirEnded:true}).expect(403);
    await post(admin,restore,{fileName,localAirEnded:true}).expect(401);
    const confirmationToken=(await post(admin,'/api/v1/db/confirm-operation',
      {fileName,action:'restore',password:DEMO_PASSWORD}).expect(200)).body.data.token;
    await post(admin,restore,{fileName,confirmationToken,localAirEnded:true}).expect(200);
    expect(await readFile(backupPath)).toEqual(originalBytes);
    expect(db.dbId).toBe(mark);
    expect(db.getRow('tasks',marker)).toBeNull();
    expect(receipts()).toEqual([accepted]);
    expect(db.listCollection('auditLogs').filter(row=>row.d.actionType==='DB_RESTORE'&&row.d.targetId===fileName)).toHaveLength(1);

    const restoredRecipient=await loginAgent(app,'reporter@akhbar.tv');
    const restoredOutsider=await loginAgent(app,'producer@akhbar.tv');
    for(let i=0;i<2;i++){
      const replay=(await post(restoredRecipient,ack,{note:'إعادة لا تُسجّل من جديد'}).expect(200)).body.receipt;
      expect(replay).toEqual(accepted.d);
    }
    const restoredOffer=(await restoredRecipient.get(offerPath).expect(200)).body.data;
    expect(restoredOffer).toMatchObject({id:offer.id,recipientId:'usr-6',taskId,stationId:east,receipt:transfer});
    expect((await post(restoredRecipient,acceptPath,{}).expect(200)).body.data).toEqual(transfer);
    expect(db.getRow('tasks',taskId)).toEqual(transferredTask);
    expect(transferAudits()).toEqual(transferAudit);
    await restoredOutsider.get(offerPath).expect(404);
    await post(restoredOutsider,acceptPath,{}).expect(404);
    // Publication headers follow existing department cooperation; station participant details do not.
    const departmentPeer=(await restoredOutsider.get(target).expect(200)).body.row;
    expect(departmentPeer).toMatchObject({receipts:[],recipients:[],canAcknowledge:false});
    expect(departmentPeer.d.references).toEqual([{available:false}]);
    const recipientPublication=(await restoredRecipient.get(target).expect(200)).body.row;
    expect(recipientPublication.d.references).toMatchObject([{id:taskId,title:assignment.title,available:true}]);
    await post(restoredOutsider,ack,{note:''}).expect(403);
    const foreignEmployee=db.getRow('users','usr-4')!;
    db.writeRow('users',foreignEmployee.id,{...foreignEmployee.d,departmentId:'production'},foreignEmployee.p,null);
    await restoredOutsider.get(target).expect(404);
    await post(restoredOutsider,ack,{note:''}).expect(404);
    role('academy-pg-reader',['tasks.view']);
    await restoredRecipient.get(target).expect(403);
    await post(restoredRecipient,ack,{note:''}).expect(403);
    await restoredRecipient.get(offerPath).expect(404);
    await post(restoredRecipient,acceptPath,{}).expect(404);
    expect(db.getRow('tasks',taskId)).toEqual(transferredTask);
    expect(transferAudits()).toEqual(transferAudit);
    expect(receipts()).toEqual([accepted]);
    expect(air()).toEqual(airBefore);
    expect(outbound).not.toHaveBeenCalled();
  } finally {
    if(transport)await new Promise<void>(resolve=>{transport!.closeAllConnections();transport!.close(()=>resolve());});
    db.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
},40_000);
