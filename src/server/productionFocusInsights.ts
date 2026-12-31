import { taskAssigneeId } from '../shared/assignedWork';
import { stationTimeZone } from '../shared/dates';
import { taskProductionEvidence, type ProductionInsight } from '../shared/productionEvidence';
import type { WorkFocusLink } from '../shared/workFocus';
import { stationBindingVisible, canRead } from './policy';
import { moduleAllowed } from './moduleAccess';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import type { recordReader } from './workFocusRecords';

const label = (value: unknown, max = 180) => typeof value === 'string' && value.trim() ? value.slice(0,max) : undefined;
const linkKey = (link: WorkFocusLink) => link.kind + ':' + link.recordId;
const cap = 150;
const open = (status:string)=>!['DONE','COMPLETED','SKIPPED','CLOSED','CANCELLED'].includes(status);
const demandFor=(steps:{status:string;estimateMinutes?:number;spentMinutes?:number}[])=>{
  let known=0,unknown=0,minutes=0;
  for(const step of steps){
    if(!open(step.status))continue;
    if(typeof step.estimateMinutes!=='number'||!Number.isFinite(step.estimateMinutes)||step.estimateMinutes<=0){unknown++;continue;}
    known++; minutes+=Math.max(0,step.estimateMinutes-(Number.isFinite(step.spentMinutes)?Math.max(0,step.spentMinutes!):0));
  }
  return {known,unknown,minutes:Math.round(minutes)};
};
export function productionFocusInsights(db: NewsroomDatabase, auth: AuthContext, record: ReturnType<typeof recordReader>, links: WorkFocusLink[]) {
  const settings = db.getRow('settings', 'singleton')?.d;
  const lookup = (kind: Parameters<NewsroomDatabase['getRow']>[0], id: string) => {
    if (!id) return;
    const row = db.getRow(kind,id);
    return row && !row.deleted && !row.d.deletedAt ? row.d : undefined;
  };
  const users = new Map<string, {id:string; name:string; role?:string}|null>();
  const person = (id?: string) => {
    if (!id) return;
    if (!users.has(id)) {
      const u=lookup('users',id);
      users.set(id,u && canRead(auth,'users',u,lookup) && stationBindingVisible(auth,u.stationId,settings)
        ? {id,name:label(u.fullName) || id,...(label(u.role,80) && {role:label(u.role,80)})} : null);
    }
    return users.get(id) || undefined;
  };
  const deadline=performance.now()+180;
  const chosen=[...new Map(links.map(link=>[linkKey(link),link])).values()];
  const items: ProductionInsight[]=[];
  for(const link of chosen.slice(0,cap)) {
    if(performance.now()>deadline) break;
    const entry=record({kind:link.kind,recordId:link.recordId});
    if(!entry) continue;
    const data=entry.data;
    const owner = person(link.kind==='tasks'?taskAssigneeId(data):link.kind==='productionCards'?data.ownerId:
      link.kind==='news'?data.authorId:link.kind==='bulletins'?data.editorId:link.kind==='bulletinStories'?data.writerId:
        link.kind==='workLogEntries'?data.employeeId:data.producerId);
    const item:ProductionInsight={ key:linkKey(link), ...(owner && {owner}), ...(label(link.dueAt,64) && {deadline:link.dueAt}),
      ...(label(data.createdAt,64) && {createdAt:data.createdAt}) };
    if(link.kind==='tasks') {
      const dependencies=(Array.isArray(data.dependsOnTaskIds)?data.dependsOnTaskIds:[]).slice(0,30);
      item.dependencies=dependencies.flatMap((id:unknown)=>{
        if(typeof id!=='string') return [];
        const other=record({kind:'tasks',recordId:id}); 
        if(!other) return [];
        return [{id,title:label(other.data.title) || 'مهمة',status:label(other.data.status,80)}];
      });
      item.blocked=data.status==='BLOCKED';
      if(item.blocked) {
        item.blockerOwner=person(data.blockerOwnerId);
        item.blockerReviewAt=label(data.blockerReviewAt,64);
      }
      item.evidence=taskProductionEvidence(data,stationTimeZone(settings?.defaultTimezone)||'UTC');
      item.demand=demandFor([{status:data.status,estimateMinutes:data.estimateMinutes,spentMinutes:data.execution?.activeSeconds/60}]);
      item.deliverables=Array.isArray(data.deliverables)?Math.min(data.deliverables.length,100):0;
    } else if(link.kind==='productionCards') {
      item.template=label(data.templateName);
      item.deliverables=Array.isArray(data.deliverables)?Math.min(data.deliverables.length,100):0;
      const steps=Array.isArray(data.steps)?data.steps.slice(0,100):[];
      const visible=steps.filter((s:any)=>stationBindingVisible(auth,s.stationId??lookup('users',s.assigneeId)?.stationId??link.stationId,settings));
      item.milestones=visible.map((s:any)=>({title:label(s.title)||label(s.type)||'مرحلة',status:label(s.status,80),
        deadline:label(s.dueAt,64),owner:person(s.assigneeId),optional:s.optional===true}));
      if(data.status==='OPEN')item.demand=demandFor(visible);
      item.blocked=visible.some((s:any)=>s.status==='BLOCKED');
      item.milestonesPartial=steps.length!==data.steps?.length || visible.length!==steps.length;
    } else if(link.kind==='episodes' || link.kind==='bulletins') {
      const row=lookup('onAir',link.recordId);
      if(row && row.status==='ENDED' && canRead(auth,'onAir',row,lookup) && Array.isArray(row.archivedPlan) && row.archivedPlan.length<=500 && Array.isArray(row.log) && row.log.length<=2000) {
        const plan=new Set<string>(row.archivedPlan.filter((x:any)=>x.countsForOutput!==false && typeof x.id==='string' &&
          (!link.stationId || x.stationId===link.stationId) && (!link.departmentId || x.departmentId===link.departmentId) &&
          stationBindingVisible(auth,x.stationId??link.stationId,settings) && moduleAllowed(auth,'air',x.stationId??link.stationId)).map((x:any)=>x.id));
        const played=new Set<string>(row.log.filter((x:any)=>plan.has(x.segmentId)&&Number.isFinite(Date.parse(x.startedAt))).map((x:any)=>x.segmentId));
        item.asRun={planned:plan.size,recorded:played.size,source:'archived-rundown'};
      }
    }
    items.push(item);
  }
  return {items,complete:items.length===chosen.length};
}
