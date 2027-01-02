import type { ProductionCenterItem } from './productionCenter';
import { stationWall } from './stationTime';
import { rosterDay } from './roster';

export type ProductionAction = {item:ProductionCenterItem; at?:number; reasons:string[]; next:string; rank:number};

export function productionAttention(items:ProductionCenterItem[], now:number, zone?:string) {
  const interventions:ProductionAction[]=[], upcoming:ProductionAction[]=[], paused:ProductionAction[]=[];
  const today=stationWall(now,zone).date;
  const chronological=(a:ProductionAction,b:ProductionAction)=>(a.at??Infinity)-(b.at??Infinity);
  for(const item of items){
    const {kind}=item.ref;
    const task=kind==='tasks';
    const status=item.status||'';
    if(kind==='programs'&&status==='HIATUS'){
      paused.push({item,reasons:['توقف مؤقت مسجّل'],next:'راجع خطة البرنامج مع المنتج.',rank:4});
      continue;
    }
    if(task&&!['TODO','IN_PROGRESS','IN_REVIEW','BLOCKED'].includes(status))continue;
    if(kind==='bulletins'&&status!=='PLANNING')continue;
    if(kind==='episodes'&&!['PLANNING','IN_PREPARATION','PREPARING','RECORDING','RECORDED','EDITING','READY','READY_FOR_BROADCAST'].includes(status))continue;
    if(!task&&kind!=='bulletins'&&kind!=='episodes'&&kind!=='bulletinStories')continue;
    const date=task?item.dueAt:item.plannedAt;
    const stamp=date&&rosterDay(date.slice(0,10))&&/T\d\d:\d\d.*(?:Z|[+-]\d\d:\d\d)$/.test(date)?Date.parse(date):NaN;
    const at=Number.isFinite(stamp)?stamp:undefined;
    const soon=at!==undefined&&at>=now&&at<=now+7200000;
    const reasons:string[]=[];
    let rank=3;
    if(task&&status==='BLOCKED'){reasons.push('المهمة متعطلة');rank=0;}
    if(task&&date&&(at!==undefined?at<now:rosterDay(date)&&date<today)){
      reasons.push('تجاوزت موعد التسليم');rank=Math.min(rank,1);
    }
    if(task&&status==='IN_REVIEW'){reasons.push('بانتظار المراجعة');rank=Math.min(rank,2);}
    if(item.checks?.text)reasons.push(kind==='episodes'?'فقرات بلا نص: '+item.checks.text:'نص القصة غير مكتمل');
    if(item.checks?.duration)reasons.push('مدة القصة غير محددة');
    if(item.checks?.approval)reasons.push('اعتماد القصة غير مكتمل');
    if(!task&&reasons.length)rank=soon?0:2;
    if(!reasons.length&&soon&&!task&&!['READY_FOR_BROADCAST','READY'].includes(status))reasons.push('اقترب الموعد المخطط، راجع الجاهزية');
    if(!soon&&!reasons.length)continue;
    const next=task?(status==='BLOCKED'?'راجع سبب التعطل ومن يتولى حلّه.':status==='IN_REVIEW'?'راجع المخرجات في المهمة.':'راجع التقدم وموعد التسليم مع المكلّف.')
      :kind==='bulletins'?'راجع نواقص النشرة في جدول البث.':kind==='episodes'?'افتح قائمة تحضير الحلقة وراجع الفقرات.':'افتح القصة وراجع النص والمدة والاعتماد.';
    const action={item,at,reasons,next,rank};
    if(reasons.length)interventions.push(action);
    if(soon)upcoming.push(action);
  }
  interventions.sort((a,b)=>a.rank-b.rank||chronological(a,b));
  upcoming.sort(chronological);
  return {interventions,upcoming,paused};
}
