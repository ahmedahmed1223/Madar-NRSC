import { AI_USAGE_EXPORT_PERMISSION, AI_USAGE_REPORT_PERMISSION } from '../shared/aiAdminUsageReport';
import type { EffectiveOversight } from '../shared/managementReports';
import { stationWall } from '../shared/stationTime';
import type { UsageFilters, UsageUnit } from '../shared/userUsageReport';
import { ALL_USAGE } from '../shared/userUsageReport';
import type { User } from '../types';
import { authorizeReport } from './aiAdminUsageReports';
import { aiUsageRequestScope, canonicalAiUsageAttempt } from './aiUsageRollup';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';

import { reportOversight } from './reportOversight';
import { assignmentScope } from '../shared/assignmentScope';
import { stationsOf } from '../shared/stations';
import { canReadGraphicsReport } from './graphicsReport';
import { cgActorVisibility } from './cgReportScope';
const activityUnits = new Map<string, UsageUnit>([
  ['NEWS','news'], ['STORY','news'], ['BULLETIN','news'], ['BULLETIN_STORY','news'],
  ['MEDIA','media'], ['PROGRAM','programs'], ['EPISODE','programs'], ['GUEST','programs'], ['TASK','tasks'],
]);
function unitForAudit(action: string, entity?: string): UsageUnit | undefined {
  if (action === 'CG_COMMAND') return 'graphics';
  if (action.startsWith('ARCHIVE_')) return 'archive';
  if (action.startsWith('WORK_LOG_')) return 'workLog';
  if (entity === 'PRODUCTION_CARD') return 'assignments';
}
export async function usageEvents(db: NewsroomDatabase, auth: AuthContext,
  users: User[], dates: { from: number; until: number; since7: number; since30: number; zone: string },
  filters: UsageFilters, aiEnabled: boolean, oversight: EffectiveOversight | null,
  workRule: EffectiveOversight | null, notes: string[]) {
  const byId = new Map(users.map(u => [u.id,u]));
  const ids = [...byId.keys()];
  const start = Math.min(dates.from, dates.since30);
  const days=new Set<string>();
  const activity=new Map<string,{count:number; days:Set<string>; units:Partial<Record<UsageUnit,number>>; last:number; active7:boolean; active30:boolean}>();
  const operations=new Set<string>();
  const settings=db.getRow('settings','singleton')?.d;
  const known=stationsOf(settings);
  const reach=assignmentScope(auth.user,settings).stations;
  const restricted=auth.user.stationScopeIds!=null;
  const graphicsTargets=new Set([...reach].filter(s=>moduleAllowed(auth,'news',s)&&moduleAllowed(auth,'reports',s)));
  const graphics=reportOversight(db,auth,'graphics');
  const tasks=reportOversight(db,auth,'tasks');
  const production=reportOversight(db,auth,'production');
  const rules:Partial<Record<UsageUnit,EffectiveOversight|null>>={
    news:production,programs:production,media:production,archive:production,
    tasks,assignments:tasks,graphics,workLog:workRule,
  };
  const units: Record<UsageUnit, (site?: string) => boolean> = {
    news: s => auth.can('news.view') && moduleAllowed(auth,'news',s),
    programs: s => auth.can('programs.view') && moduleAllowed(auth,'programmes',s),
    tasks: s => auth.can('tasks.view') && moduleAllowed(auth,'tasks',s),
    assignments: s => auth.can('cards.view') && moduleAllowed(auth,'assignments',s),
    media: s => auth.can('media.view') && moduleAllowed(auth,'media',s),
    archive: s => auth.can('media.view') && moduleAllowed(auth,'media',s),
    graphics: s => !!s && canReadGraphicsReport(auth) && graphicsTargets.has(s),
    workLog: s => auth.can('workLog.view') && moduleAllowed(auth,'tasks',s),
    ai: s => auth.can(AI_USAGE_REPORT_PERMISSION) && moduleAllowed(auth,'aiWorkspace',s),
  };
  const stations = filters.stationIds || (filters.stationId === ALL_USAGE ? [] : [filters.stationId]);
  let complete = true, unassigned = false, skipped = false, sourcesExportable=true;
  // Pages are ordered by ID, not time. Preserve the same station minute boundaries
  // even when events from the same minute are many pages apart.
  const wallDates = new Map<number,string>();
  function add(actor:string, stamp:string, unit:UsageUnit, key?:string, station?:string, department?:string, target?:string) {
    const user = byId.get(actor);
    if (!user || (filters.unit && filters.unit !== unit)) return;
    const rule=rules[unit];
    if (rule&&!rule.active || unit==='workLog'&&oversight&&!workRule) return;
    if ((restricted||oversight||rule)&&!station) { skipped=true; return; }
    if (restricted&&(!station||!reach.has(station))||!moduleAllowed(auth,'reports',station)) return;
    if (oversight&&!oversight.allows(station,department)) return;
    if (station && stations.length && !stations.includes(station)) return;
    if (department && filters.departmentId !== ALL_USAGE && department !== filters.departmentId) return;
    const subject=unit==='graphics'?target:station;
    if (!units[unit](subject??(unit==='graphics'?undefined:user.stationId)) || rule&&!rule.allows(subject,department)) return;
    if (unit==='graphics'){
      // An operator in Beirut can control Gaza. Authorize the command's destination and the actor separately.
      if(!station||!target||!cgActorVisibility(auth,graphicsTargets,known.length,graphics,actor,
        {actorStationId:station,actorDepartmentId:department}).affiliation)return;
    }
    const time = Date.parse(stamp);
    if (!Number.isFinite(time)) { complete = false; return; }
    if (time < start || time >= dates.until) return;
    if (!station || !department) unassigned = true;
    // Each row ID was already visited once by keyset paging. Store only operation IDs used to deduplicate retries.
    if(key){
      const id=JSON.stringify([unit,actor,unit==='graphics'?target:'',key]);
      if(operations.has(id))return;
      operations.add(id);
    }
    if(rule&&!rule.exportable||unit==='workLog'&&!auth.can('workLog.export'))sourcesExportable=false;
    const group=activity.get(actor)??{count:0,days:new Set<string>(),units:{} as Partial<Record<UsageUnit,number>>,last:0,active7:false,active30:false};
    activity.set(actor,group);
    if(time>=dates.since7)group.active7=true;
    if(time>=dates.since30)group.active30=true;
    if(time<dates.from)return;
    const minute=Math.floor(time/60000);
    let date=wallDates.get(minute);
    if(!date){
      date=stationWall(time,dates.zone).date;
      if(wallDates.size>=1024)wallDates.clear();
      wallDates.set(minute,date);
    }
    group.count++;
    group.last=Math.max(group.last,time);
    group.units[unit]=(group.units[unit]??0)+1;
    group.days.add(date);
    days.add(date);
  }
  if (filters.unit !== 'ai' && ids.length) for (const collection of ['activityLogs','auditLogs'] as const) {
    const auditUnit=['graphics','assignments','workLog','archive'].includes(filters.unit??'');
    if(filters.unit&&auditUnit!==(collection==='auditLogs'))continue;
    await db.scanUserUsageEvents(collection,ids,new Date(start).toISOString(),new Date(dates.until).toISOString(),event=>{
      const action=String(event.action_type||'').toUpperCase();
      if (/^(LOGIN|LOGOUT|LOGIN_FAILED|PRESENCE|HEARTBEAT|PING|SESSION|REFRESH_TOKEN)$/.test(action)) return;
      const unit=collection==='auditLogs'?unitForAudit(action,event.entity_type)
        :activityUnits.get(String(event.entity_type||'').toUpperCase());
      if(!unit)return;
      if(unit==='graphics'&&event.cg_station_id!==event.target_station_id)return;
      const key=typeof event.operation_id==='string'?event.operation_id.trim():undefined;
      add(event.user_id,event.timestamp,unit,key,event.station_id,event.department_id,event.target_station_id);
    });
  }
  if (ids.length && !oversight && aiEnabled && (!filters.unit || filters.unit === 'ai') && auth.can(AI_USAGE_REPORT_PERMISSION)) {
    const scope = authorizeReport(db,auth);
    if (scope && units.ai(scope.stationId) &&
       (!stations.length || stations.includes(scope.stationId)) &&
       (filters.departmentId === ALL_USAGE || filters.departmentId === scope.departmentId)) {
      const floor = Math.max(start,scope.retentionFloor ?? 0);
      if (floor > start) { complete = false; notes.push("بعض سجلات المساعد تسبق حدّ الاحتفاظ المتاح."); }
      const attempts = await db.readAiAdminUsageFacts(scope.stationId,scope.departmentId,floor,dates.until,5001);
      const confirmation = authorizeReport(db,auth);
      if (!confirmation || confirmation.databaseId !== scope.databaseId || confirmation.retentionFloor !== scope.retentionFloor) return null;
      if (attempts.length > 5000) complete = false;
      // Only settled attempts for the actor's own authorised pair. A fallback is not another request.
      for (const attempt of attempts.slice(0,5000)) {
        if (attempt.state !== 'settled') continue;
        let value;
        try { value = attempt.fact && canonicalAiUsageAttempt(JSON.parse(attempt.fact)); } catch { complete=false; continue; }
        if (!value || value.requestId !== attempt.request_id || value.attemptId !== attempt.attempt_id ||
          aiUsageRequestScope(value) !== attempt.scope || value.stationId !== scope.stationId ||
          value.departmentId !== scope.departmentId) { complete=false; continue; }
        add(value.actorId,new Date(value.at).toISOString(),'ai',value.requestId,scope.stationId,scope.departmentId);
      }
      if (attempts.length) notes.push("نشاط المساعد يقتصر على الطلبات المستقرّة لمحطة الحساب وقسمه.");
      if (!confirmation.canExport || !auth.can(AI_USAGE_EXPORT_PERMISSION)) sourcesExportable=false;
    }
  }
  if (unassigned) notes.push("تشمل الإحصاءات نشاط حسابات النطاق الحالي. بعض الأحداث غير منسوبة إلى محطة أو قسم وقت وقوعها.");
  if (skipped) { complete=false; notes.push("أُغفلت أحداث دون إسناد تاريخي كافٍ داخل نطاق الإشراف."); }
  if (!complete) notes.push("تغطية النشاط جزئية. تمثّل الأرقام حدًا أدنى ولا تثبت غياب أي نشاط.");
  return { activity, days, complete, sourcesExportable };
}
