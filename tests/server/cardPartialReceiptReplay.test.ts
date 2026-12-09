import type request from 'supertest';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { expect,it } from 'vitest';
import { createTestServer,DEMO_PASSWORD,loginAgent } from '../helpers';

const web={'X-NRCS-Client':'web'}, endpoint='/api/v1/data/sync', cardId='partial-receipt-boundary';
const op=(d:object,baseV?:number,requestId?:string)=>({c:'productionCards',op:'upsert',id:cardId,d:{...d,id:cardId},baseV,requestId});
const requestId=()=>randomBytes(16).toString('hex');
const post=(agent:request.Agent,operation:ReturnType<typeof op>)=>agent.post(endpoint).set(web).send({ops:[operation]});
const save=async (agent:request.Agent,operation:ReturnType<typeof op>)=>(await post(agent,operation).expect(200)).body.results[0];

it('replays an exact partial-card append without another revision, and rejects ID/payload reuse or lost permissions',async()=>{
  const f=await createTestServer({DATABASE_ENGINE:'sqlite',WIRE_POLL_MINUTES:'0',NOTIFY_DELIVERY_SECONDS:'0',STORAGE_SYNC_SECONDS:'0'});
  const {app,db}=f;
  let lost=false, armed=false;
  const transport=createServer((req,res)=>{
    if(armed&&req.method==='POST'&&req.url===endpoint){
      armed=false;
      const head=res.writeHead.bind(res);
      res.writeHead=((...args:Parameters<typeof res.writeHead>)=>{
        if(args[0]===200&&!res.headersSent&&db.getRow('productionCards',cardId)?.v===2){
          lost=true;return res.destroy();
        }
        return head(...args);
      }) as typeof res.writeHead;
    }
    app(req,res);
  });
  try{
    expect(db.engine).toBe('sqlite');
    await new Promise<void>((resolve,reject)=>transport.once('error',reject).listen(0,'127.0.0.1',resolve));
    const admin=await loginAgent(app,'admin@akhbar.tv');
    const worker=await loginAgent(app,'journalist@akhbar.tv');
    const other=await loginAgent(app,'reporter@akhbar.tv');
    expect(await save(admin,op({title:'مخرجات تجربة معزولة',kind:'PROGRAM',priority:'NORMAL',status:'OPEN',
      steps:[{id:'copy',type:'edit',status:'IN_PROGRESS',complexity:1,assigneeId:'usr-3'}]}))).toMatchObject({ok:true});
    const base=db.getRow('productionCards',cardId)!;
    const entry={id:'partial-opaque-id',kind:'NOTE',delivery:'PARTIAL',stepId:'copy',text:'تسليم تجريبي',partial:{remaining:'الجزء التالي'}};
    const append=(e:object)=>({...base.d,log:[...base.d.log,e]});
    const planned=op(append(entry),base.v,requestId());
    const socketAgent=(await import('supertest')).default.agent(transport);
    await socketAgent.post('/api/v1/auth/login').set(web).send({email:'journalist@akhbar.tv',password:DEMO_PASSWORD}).expect(200);
    armed=true;
    await expect(post(socketAgent,planned).then(res=>res.status)).rejects.toMatchObject({code:'ECONNRESET'});
    expect(lost).toBe(true);
    const original=db.getRow('productionCards',cardId)!;
    const identity=()=>({card:db.getRow('productionCards',cardId),history:db.listHistory('productionCards',cardId),
      rev:db.currentRev(),audit:db.listCollection('auditLogs'),notices:db.listCollection('notifications'),
      completed:db.listCollection('workLogCompletions')});
    const afterOnce=identity();
    expect((await save(worker,planned))).toMatchObject({ok:true,row:{v:original.v}});
    expect(identity()).toEqual(afterOnce);
    expect(await save(worker,{...planned,requestId:undefined})).toMatchObject({ok:true,row:{v:original.v}});
    const changed={...entry,text:'إعادة استخدام بمعنى مختلف'};
    expect(await save(worker,op(append(changed),base.v,planned.requestId))).toMatchObject({ok:false,code:'CONFLICT'});
    expect(await save(worker,op(append(changed),base.v,requestId()))).toMatchObject({ok:false,code:'CONFLICT'});
    expect(await save(worker,op(append({...entry,id:'another-partial-id'}),base.v,planned.requestId)))
      .toMatchObject({ok:false,code:'CONFLICT'});
    const wrongVerb=(await worker.post(endpoint).set(web).send({ops:[{
      c:'productionCards',op:'delete',id:cardId,baseV:original.v,requestId:planned.requestId,
    }]}).expect(200)).body.results[0];
    expect(wrongVerb).toMatchObject({ok:false,code:'CONFLICT'});
    expect(wrongVerb).not.toHaveProperty('current');
    const noteId='partial-token-wrong-collection';
    const unrelated = (token:string)=>worker.post(endpoint).set(web).send({ops:[{
      c:'personalNotes',op:'upsert',id:noteId,requestId:token,d:{title:'ملاحظة اختبار',body:'ملف تجريبي من صاحب الحساب',pinned:false},
    }]}).expect(200);
    const crossCollection=(await unrelated(planned.requestId!)).body.results[0];
    expect(crossCollection).toMatchObject({ok:false,code:'CONFLICT'});
    expect(crossCollection).not.toHaveProperty('row');
    expect(crossCollection).not.toHaveProperty('current');
    expect(db.getRow('personalNotes',noteId)).toBeNull();
    expect(await save(other,{...planned,requestId:undefined})).toMatchObject({ok:false,code:'FORBIDDEN'});
    expect(identity()).toEqual(afterOnce);

    const next=await save(admin,op({...original.d,title:'تعديل إداري مستقل'},original.v));
    expect(next).toMatchObject({ok:true,row:{v:3,d:{title:'تعديل إداري مستقل'}}});
    const afterEdit=identity();
    expect(await save(worker,planned)).toMatchObject({ok:false,code:'CONFLICT',current:{v:3}});
    expect(identity()).toEqual(afterEdit);
    const v3=db.getRow('productionCards',cardId)!;
    expect(await save(admin,op({...v3.d,steps:[{...v3.d.steps[0],assigneeId:'usr-6'}]},v3.v)))
      .toMatchObject({ok:true,row:{v:4}});
    const stillVisible=(await worker.get('/api/v1/data').expect(200)).body.collections.productionCards;
    expect(stillVisible.some((row:{id:string})=>row.id===cardId)).toBe(true);
    const afterReassignment=identity();
    expect(await save(worker,planned)).toMatchObject({ok:false,code:'FORBIDDEN'});
    expect(await save(worker,{...planned,requestId:undefined})).toMatchObject({ok:false,code:'FORBIDDEN'});
    expect(identity()).toEqual(afterReassignment);

    const person=db.getRow('users','usr-3')!;
    db.writeRow('users',person.id,{...person.d,customPermissions:[...person.d.customPermissions??[]],
      workflowRoles:{news:'PREPARER'}},person.p,null);
    const restricted=identity();
    const deny=await save(worker,planned);
    expect(deny).toMatchObject({ok:false,code:'FORBIDDEN'});
    expect(deny).not.toHaveProperty('row');
    expect(identity()).toEqual(restricted);
    expect((await unrelated(requestId())).body.results[0]).toMatchObject({ok:true,row:{id:noteId,v:1}});
  }finally{
    await new Promise<void>(resolve=>{transport.closeAllConnections();transport.close(()=>resolve());});
    f.close();
  }
});
