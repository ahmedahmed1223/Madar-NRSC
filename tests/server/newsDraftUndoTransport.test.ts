import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import request from 'supertest';
import { expect,it,vi } from 'vitest';
import { createTestServer,DEMO_PASSWORD,loginAgent } from '../helpers';

const web={'X-NRCS-Client':'web'};
type Case={id:string;sourceRevision:number;expectedRevision:number;requestId:string};
const endpoint=(id:string)=>'/api/v1/news/'+id+'/undo-draft-title';

it('replays a truly lost title-undo receipt at concurrent ingress and serializes distinct operator requests',async()=>{
  vi.stubEnv('MADAR_NEWS_DRAFT_UNDO','1');
  const fixture=await createTestServer({WIRE_POLL_MINUTES:'0',NOTIFY_DELIVERY_SECONDS:'0',STORAGE_SYNC_SECONDS:'0'});
  const {app,db}=fixture;
  const audit=(id:string)=>db.listCollection('auditLogs').filter(r=>r.d.actionType==='NEWS_DRAFT_TITLE_UNDONE'&&r.d.targetId===id);
  const queued=new Map<string,{wait:{req:IncomingMessage;res:ServerResponse}[]; timer:ReturnType<typeof setTimeout>}>();
  const ingress=new Map<string,number>();
  let droppedId:string|undefined;
  let drops=0;
  const transport=createServer((req,res)=>{
    const route=req.url;
    if(req.method!=='POST'||!route?.endsWith('/undo-draft-title'))return app(req,res);
    const group=req.headers['x-training-barrier'];
    if(typeof group!=='string'||!['same-id','distinct-id'].includes(group))return app(req,res);
    ingress.set(group,(ingress.get(group)??0)+1);
    const ready={req,res};
    let batch=queued.get(group);
    if(!batch){
      const timer=setTimeout(()=>{
        for(const pending of queued.get(group)?.wait??[])pending.res.writeHead(503).end();
        queued.delete(group);
      },4_000);
      batch={wait:[],timer};
      queued.set(group,batch);
    }
    batch.wait.push(ready);
    if(batch.wait.length!==2)return;
    clearTimeout(batch.timer);
    queued.delete(group);
    for(const {req:pending,res:out} of batch.wait){
      if(pending.headers['x-training-drop-ack']==='1'){
        const head=out.writeHead.bind(out);
        out.writeHead=((...args:Parameters<typeof out.writeHead>)=>{
          const rowId=route.split('/')[4];
          if(!out.headersSent&&args[0]===200&&db.getRow('news',rowId)?.v===3&&audit(rowId).length===1){
            droppedId=rowId; drops++; return out.destroy();
          }
          return head(...args);
        }) as typeof out.writeHead;
      }
      app(pending,out);
    }
  });
  try{
    await new Promise<void>((resolve,reject)=>transport.once('error',reject).listen(0,'127.0.0.1',resolve));
    const actor=await loginAgent(app,'journalist@akhbar.tv');
    const realA=request.agent(transport),realB=request.agent(transport);
    for(const agent of [realA,realB]){
      await agent.post('/api/v1/auth/login').set(web).send({email:'journalist@akhbar.tv',password:DEMO_PASSWORD}).expect(200);
    }
    const createDraft=async ():Promise<Case>=>{
      const id='undo-wire-'+randomUUID();
      const send=async (d:Record<string,unknown>,baseV?:number)=>{
        const result=(await actor.post('/api/v1/data/sync').set(web)
          .send({ops:[{c:'news',op:'upsert',id,d,baseV}]}).expect(200)).body.results[0];
        expect(result).toMatchObject({ok:true});
      };
      await send({id,title:'العنوان الأصلي',shortTitle:'مختصر',slug:id,content:'<p>نص ثابت</p>',summary:'',mainImageUrl:'',
        sourceId:'',categoryId:'cat-1',status:'DRAFT',priority:'NORMAL',keywords:[],authorId:'usr-3'});
      const initial=db.getRow('news',id)!;
      await send({...initial.d,title:'العنوان الجديد'},initial.v);
      const current=db.getRow('news',id)!;
      expect([initial.v,current.v]).toEqual([1,2]);
      return {id,sourceRevision:initial.v,expectedRevision:current.v,requestId:randomUUID()};
    };
    const undo=(agent:request.Agent,entry:Case,group?:string,drop=false)=>{
      const {id,...body}=entry;
      const action=agent.post(endpoint(id)).set(web);
      if(group)action.set('x-training-barrier',group);
      if(drop)action.set('x-training-drop-ack','1');
      return action.send(body).timeout({response:12_000,deadline:16_000});
    };
    const inspect=(i:Case)=>{
      expect(db.getRow('news',i.id)).toMatchObject({v:3,d:{title:'العنوان الأصلي',status:'DRAFT',content:'<p>نص ثابت</p>'}});
      expect(db.listHistory('news',i.id).map(r=>[r.version,r.data.title])).toEqual([[2,'العنوان الجديد'],[1,'العنوان الأصلي']]);
      expect(audit(i.id)).toHaveLength(1);
    };
    const same=await createDraft();
    const distinct=await createDraft();
    const notifications=db.listCollection('notifications');
    const [lost,received]=await Promise.allSettled([
      undo(realA,same,'same-id',true).then(res=>res.status),
      undo(realB,same,'same-id').expect(200),
    ]);
    expect(ingress.get('same-id')).toBe(2);
    expect(lost).toMatchObject({status:'rejected',reason:{code:'ECONNRESET'}});
    expect(drops).toBe(1);
    expect(droppedId).toBe(same.id);
    if(received.status!=='fulfilled')throw received.reason;
    const receipt=received.value.body.data;
    expect(receipt).toMatchObject({newsId:same.id,revision:3,expectedRevision:2,sourceRevision:1});
    expect((await undo(realA,same).expect(200)).body.data).toEqual(receipt);
    inspect(same);

    const [one,two]=await Promise.all([undo(realA,distinct,'distinct-id'),undo(realB,{...distinct,requestId:randomUUID()},'distinct-id')]);
    expect(ingress.get('distinct-id')).toBe(2);
    expect([one.status,two.status].sort()).toEqual([200,409]);
    expect([one,two].find(r=>r.status===409)?.body).toMatchObject({code:'DRAFT_UNDO_CONFLICT'});
    inspect(distinct);
    expect(db.listCollection('notifications')).toEqual(notifications);

    const current=db.getRow('settings','singleton')!;
    db.writeRow('settings',current.id,{...current.d,moduleAccess:{news:{mode:'disabled'}}},current.p,null);
    const denied=await undo(realA,same).expect(404);
    expect(denied.body.data).toBeUndefined();
    inspect(same);
  }finally{
    for(const batch of queued.values()){
      clearTimeout(batch.timer);
      for(const {res} of batch.wait)res.destroy();
    }
    await new Promise<void>(resolve=>{transport.closeAllConnections();transport.close(()=>resolve());});
    fixture.close();
    vi.unstubAllEnvs();
  }
},35_000);
