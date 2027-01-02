import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import type { ProductionCenterItem } from '../../src/shared/productionCenter';
import { productionAttention } from '../../src/shared/productionAttention';

it('returns only readable checks without inferring missing video or exposing another station', async () => {
  const fixture = await createTestServer();
  try {
    const { db, app } = fixture;
    const settings = db.getRow('settings','singleton')!;
    db.writeRow('settings','singleton',{...settings.d,defaultTimezone:'Asia/Beirut',
      stations:[{id:'gaza',name:'غزة'},{id:'beirut',name:'بيروت'}]},settings.p,null);
    const actor = db.getRow('users','usr-3')!;
    db.writeRow('users',actor.id,{...actor.d,stationId:'gaza',stationScopeIds:['gaza'],
      customPermissions:['bulletins.view','programs.view','episodes.view','rundown.view']},actor.p,null);
    const user = await loginAgent(app,actor.d.email);
    const admin = await loginAgent(app,'admin@akhbar.tv');
    for (const stationId of ['gaza','beirut']) {
      const common = {stationId,title:'فحص الموعد '+stationId,editorId:actor.id,producerId:actor.id,startTime:'00:15',status:'PLANNING'};
      const bulletinId='plan-'+stationId;
      db.writeRow('bulletins',bulletinId,{...common,id:bulletinId,date:'2026-12-09'},-400,null);
      for (const floated of [false,true]) {
        const id=(floated?'floated-':'story-')+stationId;
        db.writeRow('bulletinStories',id,{...common,id,bulletinId,writerId:actor.id,floated,
          slug:common.title,type:'READER',script:'',status:'DRAFT'},-401,null);
      }
      const programId='program-'+stationId;
      db.writeRow('programs',programId,{...common,id:programId,name:common.title,status:'ACTIVE'},-402,null);
      db.writeRow('episodes','show-'+stationId,{...common,id:'show-'+stationId,programId,broadcastDate:'2026-12-09',
        rundown:[{id:'empty',segmentType:'INTRO',scriptText:''},{id:'ad',segmentType:'BREAK'},
          {id:'pkg',segmentType:'REPORT',scriptText:'private-script',mediaIds:['private-media']}]},-403,null);
    }
    const rev=db.currentRev();
    const page=(await user.get('/api/v1/production-center').query({q:'فحص الموعد'}).expect(200)).body;
    const find=(id:string)=>page.items.find((row:ProductionCenterItem)=>row.ref.id===id);
    expect(find('plan-gaza')).toMatchObject({plannedAt:'2026-12-08T22:15:00.000Z'});
    expect(find('story-gaza')?.checks).toEqual({text:1,approval:1,duration:1});
    expect(find('floated-gaza')?.checks).toBeUndefined();
    expect(find('show-gaza')).toBeUndefined();
    await user.get('/api/v1/production-center?kind=episodes').expect(403);
    const permitted=(await admin.get('/api/v1/production-center').query({q:'فحص الموعد',kind:'episodes',station:'gaza'}).expect(200)).body;
    expect(permitted.items).toMatchObject([{ref:{id:'show-gaza'},checks:{text:1},plannedAt:'2026-12-08T22:15:00.000Z'}]);
    expect(JSON.stringify(permitted.items)).not.toMatch(/beirut|private-|video/i);
    expect(JSON.stringify(page.items)).not.toMatch(/beirut|private-|video/i);
    await user.get('/api/v1/production-center?station=beirut').expect(403);
    expect(db.currentRev()).toBe(rev);
  } finally { await fixture.close(); }
});

it('separates deadlines, reviews and confirmed checks from scheduled work', () => {
  const now=Date.parse('2026-12-08T21:30:00Z');
  const item=(kind:ProductionCenterItem['ref']['kind'],id:string,status:string,extra:Partial<ProductionCenterItem>={}):ProductionCenterItem=>
    ({ref:{kind,id},title:id,path:'/'+kind+'/'+id,status,stage:'active',...extra});
  const items=[
    item('tasks','past','TODO',{dueAt:'2026-12-07'}),
    item('tasks','today','TODO',{dueAt:'2026-12-08'}),
    item('tasks','closed','DONE',{dueAt:'2026-12-07'}),
    item('tasks','review','IN_REVIEW'),
    item('tasks','block','BLOCKED',{dueAt:'2026-12-06'}),
    item('tasks','next','TODO',{dueAt:'2026-12-09T00:10:00+02:00'}),
    item('tasks','unknown','TODO',{dueAt:'2026-02-30'}),
    item('programs','paused','HIATUS',{stage:'blocked'}),
    item('programs','other','ACTIVE'),
    item('episodes','episode','READY_FOR_BROADCAST',{plannedAt:'2026-12-08T23:30:00Z'}),
    item('episodes','script','EDITING',{checks:{text:2}}),
    item('bulletins','soon','PLANNING',{plannedAt:'2026-12-08T21:55:00Z'}),
    item('bulletins','later','PLANNING',{plannedAt:'2026-12-08T23:30:01Z'}),
    item('bulletins','ended','DONE',{plannedAt:'2026-12-08T22:15:00Z'}),
  ];
  const result=productionAttention(items,now,'Asia/Beirut');
  expect(result.upcoming.map(x=>x.item.title)).toEqual(['soon','next','episode']);
  expect(result.interventions.map(x=>x.item.title).sort()).toEqual(['block','past','review','script','soon']);
  expect(result.paused.map(x=>x.item.title)).toEqual(['paused']);
  expect(productionAttention([items[1]],Date.parse('2026-12-08T22:00:00Z'),'Asia/Beirut').interventions).toHaveLength(1);
});
