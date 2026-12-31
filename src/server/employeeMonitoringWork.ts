import type { CollectionName, EntityRow } from '../shared/collections';
import { addDaysIso } from '../shared/dates';
import { findDepartmentId } from '../shared/departments';
import type { EmployeeAvailabilityRow, EmployeeDetailData, EmployeeDetailRow } from '../shared/employeeAvailability';
import { managerScope } from '../shared/managerToday';
import { deskOpen, fieldIntake } from '../shared/newsWorkflow';
import { stepTypesOf, type ProductionCard } from '../shared/productionCards';
import { rosterDay } from '../shared/roster';
import { stationGroupsOf } from '../shared/stations';
import { stationWall } from '../shared/stationTime';
import { taskCategoriesOf } from '../shared/taskCustomization';
import { taskEventLabel, taskTimeline } from '../shared/taskTimeline';
import { collectWork, WORK_SOURCE_NAMES } from '../shared/workload';
import { confirmedDeliveryKeys, type WorkLogReportEntry } from '../shared/workLogReport';
import { canManageWorkLogScope } from '../shared/workLogScope';
import type { NewsItem, User } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import type { EmployeeScope } from './employeeAvailability';
import { reportPageReader } from './managementScope';
import { moduleAllowed, moduleAllowsRecord } from './moduleAccess';
import { canRead } from './policy';
import { reportOversight } from './reportOversight';
import { completionDate, reportCompletions, type CompletionSnapshot } from './workLog';

const readLimit=12000;
type Member=User & {departmentId:string;stationId:string};
type WorkProjection={
  totals:Map<string,{open:number;overdue:number;blocked:number}>;
  open:EmployeeDetailRow[]; events:EmployeeDetailRow[]; partial:boolean;
};
const timestamp=(value?:string)=>value&&Number.isFinite(Date.parse(value))?value:null;
const safeTitle=(title:unknown,fallback:string)=>typeof title==='string'&&title.trim()?title.slice(0,240):fallback;
type WorkCollection='tasks'|'productionCards'|'news'|'requests';

/** Same current owner as deskQueues. This changes neither the writer nor the authorization subject. */
function deskOwner(story:NewsItem){
  if(!deskOpen(story))return;
  const correction=story.revisionFollowup?.completedAt?undefined:story.revisionFollowup;
  return correction??story.deskAssignment??story.deskReceipt;
}

/** Apply the original workload gate, record ACL and each report's own scope before ranking. */
export function readEmployeeWork(db:NewsroomDatabase,auth:AuthContext,scope:EmployeeScope,
  members:Member[],now:number,zone:string,timelineId?:string):WorkProjection {
  const result:WorkProjection={totals:new Map(),open:[],events:[],partial:false};
  const {settings,teams,stations,leadership}=scope;
  const all=auth.can('workload.view_all'), station=auth.can('workload.view');
  if(!members.length||!scope.screen('workload')||!all&&!station&&!auth.can('workload.view_department'))return result;
  const allowed=managerScope(auth.user,stations,all,stationGroupsOf(settings));
  const own=findDepartmentId(auth.user,teams);
  const taskRule=reportOversight(db,auth,'tasks'),productionRule=reportOversight(db,auth,'production');
  const people=new Map(members.filter(u=>allowed.has(u.stationId)&&
    (all||station||own===u.departmentId||!!leadership.departmentFor(u))).map(u=>[u.id,u]));
  if(!people.size)return result;
  // Record policy checks can consult the same settings or accounts for thousands of rows.
  // This cache lives only for the authenticated request and never crosses permission changes.
  const lookups=new Map<string,EntityRow['d']>();
  const lookup=(c:CollectionName,id:string)=>{
    if(c==='settings'&&id==='singleton')return settings;
    const key=c+'/'+id;
    if(!lookups.has(key)&&lookups.size<5000)lookups.set(key,db.getRow(c,id)?.d);
    return lookups.has(key)?lookups.get(key):db.getRow(c,id)?.d;
  };
  const reader=reportPageReader(db,readLimit);
  const records=new Map<string,EntityRow['d']>();
  function permitted(collection:WorkCollection,permission:string,module:'tasks'|'assignments'|'news'|'requests',nav:string){
    if(!auth.can(permission)||!scope.screen(nav)||!moduleAllowed(auth,module))return [];
    const rule=collection==='news'?productionRule:taskRule;
    if(rule&&!rule.active)return [];
    const locations=new Set<string>();
    for(const u of people.values()){
      if(!moduleAllowed(auth,module,u.stationId)||rule&&!rule.allows(u.stationId,u.departmentId))continue;
      locations.add(u.stationId);
      if(!result.totals.has(u.id))result.totals.set(u.id,{open:0,overdue:0,blocked:0});
    }
    if(!locations.size)return [];
    const permittedRows:EntityRow['d'][]=[];
    for(const {d:row} of reader.read(collection, { candidateStations: [...locations] })){
      const site=row.stationId??row.ownerStationId;
      if(site&&!locations.has(site)||rule&&!rule.allows(site,row.departmentId)||
        !canRead(auth,collection,row,lookup)||!moduleAllowsRecord(auth,module,collection,row,lookup))continue;
      permittedRows.push(row);
      records.set(nav+'/'+row.id,row);
    }
    return permittedRows;
  }
  const tasks=permitted('tasks','tasks.view','tasks','tasks');
  const cards=permitted('productionCards','cards.view','assignments','cards');
  const news=permitted('news','news.view','news','news-editor');
  const requests=permitted('requests','requests.manage','requests','requests');
  if(reader.partial){
    result.partial=true;
    result.totals.clear();
    return result;
  }
  const work=collectWork({tasks,cards,news,requests,users:members,now,
    stepTypes:stepTypesOf(settings),taskCategories:taskCategoriesOf(settings)});
  const today=stationWall(now,zone).date;
  const counted=new Set<string>();
  for(const item of work){
    if(counted.has(item.key))continue;
    const row=records.get(item.ref.nav+'/'+item.ref.id);
    if(!row)continue;
    const owner=item.source==='NEWS'?deskOwner(row):undefined;
    // Incomplete field dispatches still require editing even while stored as UNDER_REVIEW.
    if(!item.open&&!(owner&&fieldIntake(row)))continue;
    const responsible=owner?owner.userId:item.userId;
    if(!responsible)continue;
    const person=people.get(responsible),count=result.totals.get(responsible);
    // For news collectWork infers stationId from the author. A reassignment requires
    // the record's actual station and must never fall back to an in-scope writer.
    const site=row.stationId??row.ownerStationId;
    if(!person||!count||site&&site!==person.stationId||owner&&!site||
      !owner&&item.stationId&&item.stationId!==person.stationId||
      row.departmentId&&row.departmentId!==person.departmentId)continue;
    const rule=item.source==='NEWS'?productionRule:taskRule;
    if(rule&&!rule.allows(person.stationId,person.departmentId))continue;
    counted.add(item.key);
    const overdue=rosterDay(item.dueAt)?item.dueAt<today:item.overdue;
    count.open++;
    if(overdue)count.overdue++;
    if(item.blocked)count.blocked++;
    // The list and assignment picker never return source titles or identifiers.
    if(members.length===1){
      const source=WORK_SOURCE_NAMES[item.source];
      result.open.push({id:item.key,title:safeTitle(item.title,source),source,
        label:item.blocked?'متعطل':overdue?'متأخر':'جارٍ',at:timestamp(item.startedAt),
        dueAt:timestamp(item.dueAt)??undefined,overdue,blocked:item.blocked,ref:item.ref});
    }
  }
  const target=timelineId&&people.get(timelineId);
  if(!target||!result.totals.has(target.id))return result;
  // Timeline entries require a recorded actor and instant. Never infer actions from a session or the assignee.
  function log(record:EntityRow['d'],ref:NonNullable<EmployeeDetailRow['ref']>,by:string|undefined,
    at:string|undefined,source:string,label:string,sequence?:number|string){
    if(!by||by!==timelineId||!at||!Number.isFinite(Date.parse(at))||Date.parse(at)>now||
      (record.stationId??record.ownerStationId)!==targetSite||
      record.departmentId&&record.departmentId!==targetTeam)return;
    if(result.events.length>=readLimit){result.partial=true;return;}
    result.events.push({id:[ref.nav,ref.id,at,sequence??label].join('/'),at,title:safeTitle(record.title,source),source,label,ref});
  }
  const targetSite=target.stationId,targetTeam=target.departmentId;
  for(const task of tasks){
    if(task.stationId!==targetSite||task.departmentId&&task.departmentId!==targetTeam)continue;
    for(const event of taskTimeline(task)){
      log(task,{nav:'tasks',id:task.id},event.byId,event.at,WORK_SOURCE_NAMES.TASK,taskEventLabel(event),event.sequence);
    }
  }
  for(const card of cards as ProductionCard[]){
    for(const event of card.log??[]){
      if(event.stationId&&event.stationId!==targetSite)continue;
      const label=event.delivery?'تسليم مخرج':event.kind==='STEP'?'تحديث خطوة':'إضافة ملاحظة';
      log(card,{nav:'cards',id:card.id},event.byId,event.at,WORK_SOURCE_NAMES.CARD_STEP,label,event.id);
    }
  }
  for(const newsItem of news)for(const event of newsItem.workflowLogs??[])
    log(newsItem,{nav:'news-editor',id:newsItem.id},event.changedBy?.id,event.timestamp,WORK_SOURCE_NAMES.NEWS,'تغيير الحالة التحريرية',event.id);
  for(const request of requests)for(const event of request.history??[])
    log(request,{nav:'requests',id:request.id},event.byId,event.at,WORK_SOURCE_NAMES.REQUEST,'تحديث الطلب',event.id);
  return result;
}

function workLogScope(db:NewsroomDatabase,auth:AuthContext,scope:EmployeeScope,employee:EmployeeAvailabilityRow) {
  const {station:stationId,department:departmentId}=employee;
  const rule=reportOversight(db,auth,'workLog');
  if(!auth.can('workLog.view')||!scope.screen('work-log')||!moduleAllowed(auth,'tasks',stationId)||
    (rule?!rule.allows(stationId,departmentId):
      !canManageWorkLogScope(auth,{stationId,departmentId},scope.teams,scope.settings)))return null;
  // A transfer must not move a historical record to the employee's current station.
  return (entry:{employeeId:string;stationId?:string;departmentId?:string})=>
    entry.employeeId===employee.id&&entry.stationId===stationId&&entry.departmentId===departmentId;
}

type Achievement=WorkLogReportEntry & {id:string;title:string;at:string};
type Window={from:string;to:string;zone:string;now:number};
function achievements(db:NewsroomDatabase,auth:AuthContext,scope:EmployeeScope,employee:EmployeeAvailabilityRow,period:Window){
  const output:{rows:EmployeeDetailRow[];partial:boolean;available:boolean}={rows:[],partial:false,available:false};
  const {station:stationId,department:departmentId}=employee;
  const accepts=workLogScope(db,auth,scope,employee);
  if(!accepts)return output;
  const snapshot={} as CompletionSnapshot;
  const reader=reportPageReader(db,readLimit);
  for(const kind of ['tasks','productionCards','workLogEntries','workLogCompletions'] as const){
    // Task completions retain the explicit historical task station, and
    // reportCompletions still resolves any durable source by its ID.
    // Cards and durable completions can be reattributed by a reviewed step;
    // never narrow their source rows by the card/current employee station.
    const readScope = kind === 'tasks' ? { candidateStations: [stationId] } :
      kind === 'workLogEntries' ? { employeeId: employee.id } : undefined;
    snapshot[kind]=[...reader.read(kind, readScope)];
    if(reader.partial)return {...output,partial:true};
  }
  const inPeriod=(day:string)=>rosterDay(day)&&period.from<=day&&day<=period.to;
  const manual:Achievement[]=snapshot.workLogEntries.flatMap(({d})=>{
    if(!accepts(d)||!inPeriod(d.workDate)||d.createdAt&&!(Date.parse(d.createdAt)<=period.now)||
      !['approved','recorded'].includes(d.status))return [];
    return [{id:'entry/'+d.id,title:safeTitle(d.templateSnapshot?.title,'إنجاز'),at:d.workDate,
      employeeId:d.employeeId,departmentId,stationId,workDate:d.workDate,source:d.source,status:d.status,templateId:d.templateId}];
  });
  const photos=new Set(snapshot.workLogEntries.filter(({d})=>accepts(d)&&inPeriod(d.workDate)&&
    d.templateSnapshot?.profile==='photography').map(({id})=>id));
  const completed:Achievement[]=reportCompletions(db,auth,accepts,id=>photos.has(id),snapshot).flatMap(item=>{
    if(!(Date.parse(item.completedAt)<=period.now))return [];
    const day=completionDate(item,period.zone);
    if(!inPeriod(day))return [];
    return [{id:'delivery/'+item.id,title:'إنجاز مسجّل من العمل',at:item.workDate||item.completedAt,
      employeeId:employee.id,departmentId,stationId,workDate:day,source:item.source,status:item.reviewStatus??'recorded',
      templateId:item.source.kind,delivery:{completedAt:item.completedAt,stepId:item.stepId}}];
  });
  const all=[...manual,...completed];
  const keys=confirmedDeliveryKeys(all),seen=new Set<string>();
  for(const item of all){
    const key=keys.get(item)??item.id;
    if(seen.has(key))continue;
    seen.add(key);
    output.rows.push({id:item.id,title:item.title,source:'سجل العمل',label:item.status==='approved'?'معتمد':'مسجّل',at:item.at});
  }
  output.available=true;
  return output;
}

type DetailInput=Pick<EmployeeDetailData,'at'|'zone'|'employee'|'partial'|'section'|'days'|'page'>;
export function employeeDetails(db:NewsroomDatabase,auth:AuthContext,scope:EmployeeScope,
  work:WorkProjection,request:DetailInput):EmployeeDetailData {
  const {section,employee,zone,days}=request;
  const now=Date.parse(request.at),to=stationWall(now,zone).date;
  const from=addDaysIso(to,1-days);
  let available=work.totals.has(employee.id),partial=work.partial,rows=work.open;
  if(section==='achievements'){
    const result=achievements(db,auth,scope,employee,{from,to,zone,now});
    rows=result.rows;
    partial=result.partial;
    available=result.available;
  }else if(section==='timeline'){
    const accepts=workLogScope(db,auth,scope,employee);
    if(accepts){
      available=true;
      const reader=reportPageReader(db,readLimit);
      for(const {d,id} of reader.read('workLogEntries', { employeeId: employee.id })){
        // A supervisor can record on someone's behalf. Do not credit that action to the employee.
        if(!accepts(d)||d.recordedById!==employee.id||!(Date.parse(d.createdAt)<=now))continue;
        work.events.push({id:'entry/'+id,title:safeTitle(d.templateSnapshot?.title,'إنجاز'),
          at:d.createdAt,source:'سجل العمل',label:'تسجيل إنجاز'});
      }
      partial=partial||reader.partial;
    }
    const seen=new Set<string>();
    rows=work.events.filter(row=>{
      if(!row.at||seen.has(row.id)||stationWall(Date.parse(row.at),zone).date<from)return false;
      seen.add(row.id);
      return true;
    });
  }
  const time=(row:EmployeeDetailRow)=>row.at?Date.parse(row.at):0;
  const rank=(row:EmployeeDetailRow)=>(row.overdue?2:0)+(row.blocked?1:0);
  rows.sort((a,b)=>rank(b)-rank(a)||time(b)-time(a)||a.id.localeCompare(b.id));
  const size=20,pages=Math.max(1,Math.ceil(rows.length/size)),page=Math.min(request.page,pages);
  return {...request,available,partial:request.partial||partial,total:rows.length,page,pages,
    rows:rows.slice((page-1)*size,page*size)};
}
