import {expect,it,vi} from 'vitest';
import {createTestServer,loginAgent} from '../helpers';
const endpoint='/api/v1/production-center';
it('returns canonical bounded records, exact station and optional topic filters without writing or widening source access',async()=>{
 const server=await createTestServer();
 try{
  const {db,app}=server;
  const settings=db.getRow('settings','singleton')!;
  db.writeRow('settings','singleton',{...settings.d,stations:[{id:'gaza',name:'غزة',linkedIds:[]},{id:'beirut',name:'بيروت',linkedIds:[]}]},settings.p,null);
  const journalist=db.getRow('users','usr-3')!;
  db.writeRow('users',journalist.id,{...journalist.d,stationId:'gaza',stationScopeIds:['gaza']},journalist.p,null);
  for(const [id,station] of [['center-gaza','gaza'],['center-beirut','beirut']])db.writeRow('news',id,{id,title:'تجربة المركز '+id,stationId:station,authorId:journalist.id,status:'DRAFT'},0,null);
  const admin=await loginAgent(app,'admin@akhbar.tv'),user=await loginAgent(app,journalist.d.email);
  const rev=db.currentRev();
  const visible=(await user.get(endpoint+'?kind=news&q=تجربة المركز').expect(200)).body;
  expect(visible.items.map((x:any)=>x.ref.id)).toEqual(['center-gaza']);
  await user.get(endpoint+'?kind=news&station=beirut').expect(403);
  expect((await admin.get(endpoint+'?kind=news&station=beirut&q=تجربة المركز').expect(200)).body.items.map((x:any)=>x.ref.id)).toEqual(['center-beirut']);
  expect(db.currentRev()).toBe(rev);
  const topic=(await admin.post('/api/v1/work-focus').set('X-NRCS-Client','web').send({title:'موضوع اختبار',startsOn:'2020-01-01',endsOn:'2099-01-01',stationIds:[],departmentIds:[],priority:'NORMAL',state:'OPEN'}).expect(201)).body;
  await admin.post('/api/v1/work-focus/'+topic.id+'/links').set('X-NRCS-Client','web').send({kind:'news',recordId:'center-gaza'}).expect(200);
  expect((await admin.get(endpoint+'?topic='+topic.id).expect(200)).body.items.map((x:any)=>x.ref.id)).toEqual(['center-gaza']);
  const noPermissions=db.getRow('users','usr-3')!;
  db.writeRow('users',noPermissions.id,{...noPermissions.d,customPermissions:['!news.view','!bulletins.view','!episodes.view','!rundown.view','!programs.view','!programs.manage','!tasks.view','!cards.view','!requests.view','!requests.create','!media.view','!media.upload','!bulletins.edit','!bulletins.manage','!bulletins.approve','!episodes.create','!episodes.edit','!tasks.create_assign','!requests.manage']},noPermissions.p,null);
  await user.get(endpoint).expect(403);
 }finally{server.close();}
});
it('keyset pagination has exact distinct IDs, no hidden count, and cursors cannot be reused across actor, filter or revision',async()=>{
 const server=await createTestServer();
 try{
  const {db,app}=server;const admin=await loginAgent(app,'admin@akhbar.tv'),other=await loginAgent(app,'journalist@akhbar.tv');
  for(let i=0;i<75;i++){const id='center-page-'+String(i).padStart(3,'0');db.writeRow('news',id,{id,title:'تغطية ترقيم خاصة '+id,stationId:'gaza',status:'DRAFT',authorId:'usr-1'},0,null);}
  const url=endpoint+'?kind=news&q=تغطية ترقيم خاصة';
  const first=(await admin.get(url).expect(200)).body;
  expect(first.items).toHaveLength(40);expect(first.complete).toBe(false);expect(first.nextCursor).toBeTruthy();
  const next=(await admin.get(url+'&cursor='+encodeURIComponent(first.nextCursor)).expect(200)).body;
  expect(next.items).toHaveLength(35);expect(next.complete).toBe(true);
  const ids=[...first.items,...next.items].map((x:any)=>x.ref.id);
  expect(new Set(ids).size).toBe(75);
  expect(ids.sort()).toEqual(Array.from({length:75},(_,i)=>'center-page-'+String(i).padStart(3,'0')));
  await other.get(url+'&cursor='+encodeURIComponent(first.nextCursor)).expect(409);
  await admin.get(endpoint+'?kind=news&q=مختلف&cursor='+encodeURIComponent(first.nextCursor)).expect(409);
  db.writeRow('news','center-added',{id:'center-added',title:'تغطية ترقيم خاصة',stationId:'gaza',authorId:'usr-1',status:'DRAFT'},0,null);
  await admin.get(url+'&cursor='+encodeURIComponent(first.nextCursor)).expect(409);
 }finally{server.close();}
});
it('round-robin pages across source types keep all exact matching records and do not repeat keys',async()=>{
 const server=await createTestServer();
 try{
  const {db,app}=server;const admin=await loginAgent(app,'admin@akhbar.tv');
  const ids:string[]=[];
  for(const kind of ['news','tasks'] as const)for(let i=0;i<46;i++){
    const id='multi-'+String(i).padStart(3,'0');ids.push(kind+':'+id);
    db.writeRow(kind,id,{id,title:'تجربة متعددة المخرجات '+id,status:kind==='news'?'DRAFT':'TODO',stationId:'gaza',authorId:'usr-1',assigneeId:'usr-1'},0,null);
  }
  const all:string[]=[],url=endpoint+'?q=تجربة متعددة المخرجات';
  let cursor:string|undefined,complete=false;
  for(let page=0;page<20&&!complete;page++){
    const value=(await admin.get(url+(cursor?'&cursor='+encodeURIComponent(cursor):'')).expect(200)).body;
    all.push(...value.items.map((item:any)=>item.ref.kind+':'+item.ref.id));cursor=value.nextCursor;complete=value.complete;
  }
  expect(complete).toBe(true);
  expect(new Set(all).size).toBe(92);
  expect(all.sort()).toEqual(ids.sort());
 }finally{server.close();}
});

it('bounds scanned rows even with no matching records and continues exactly to later material',async()=>{
 const server=await createTestServer();
 try{
  const {db,app}=server;const admin=await loginAgent(app,'admin@akhbar.tv');
  db.transaction(()=>{
    for(let i=0;i<320;i++){
      const id='center-unrelated-'+String(i).padStart(4,'0');
      db.writeRow('news',id,{id,title:'مادة أخرى '+id,stationId:'gaza',authorId:'usr-1',status:'DRAFT'},-1000+i,null);
    }
    db.writeRow('news','center-late-match',{id:'center-late-match',title:'عنوان مميز للغاية',stationId:'gaza',authorId:'usr-1',status:'DRAFT'},-600,null);
  });
  const original=db.listCollectionPageAfter.bind(db);let scanned=0;
  const spy=vi.spyOn(db,'listCollectionPageAfter').mockImplementation((...args)=>{const rows=original(...args);scanned+=rows.length;return rows;});
  const url=endpoint+'?kind=news&q=عنوان مميز للغاية';
  try{
    const started=performance.now();const first=(await admin.get(url).expect(200)).body;
    expect(scanned).toBeLessThanOrEqual(300);expect(first.complete).toBe(false);expect(first.items).toEqual([]);
    console.info('production center bounded empty-page latency (local fixture, ms):',Math.round(performance.now()-started),'scanned:',scanned);
    let cursor=first.nextCursor,complete=false;const ids:string[]=[];
    for(let page=0;page<20&&!complete;page++){
      scanned=0;const value=(await admin.get(url+'&cursor='+encodeURIComponent(cursor)).expect(200)).body;
      expect(scanned).toBeLessThanOrEqual(300);ids.push(...value.items.map((item:any)=>item.ref.id));cursor=value.nextCursor;complete=value.complete;
    }
    expect(complete).toBe(true);expect(ids).toEqual(['center-late-match']);
  }finally{spy.mockRestore();}
 }finally{server.close();}
});
