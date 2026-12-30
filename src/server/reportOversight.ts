import { Router } from 'express';
import { z } from 'zod';
import { type EffectiveOversight, type ManagementSource, type OversightRule, sourceLabels } from '../shared/managementReports';
import { departmentsAtStation, departmentsOf, findDepartmentId } from '../shared/departments';
import { hasStationScopeRestriction, stationGroupsOf, stationScope, stationsOf } from '../shared/stations';
import { recordAuditEntry } from './businessAudit';
import { moduleAllowed } from './moduleAccess';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import type { User } from '../types';

const key = (user:string) => 'management.oversight.v1.' + user;
const id = z.string().trim().min(1).max(210);
const schema = z.object({
  supervisor:id, version:z.number().int().nonnegative(), observerDepartment:id,
  stations:z.array(id).min(1).max(128), departments:z.array(id).max(60),
  sources:z.array(z.enum(Object.keys(sourceLabels) as [ManagementSource,...ManagementSource[]])).min(1).max(6),
  enabled:z.boolean(), exportable:z.boolean().default(false), annotate:z.boolean().default(false),
}).strict();

export function hasReportRule(db:NewsroomDatabase, user:string) {
  return !!db.getMeta(key(user));
}

/** Only fold this value into the authenticated account's access stamp. Never send the rule to clients. */
export function reportScopeRevision(db: NewsroomDatabase, user: string) {
  const stored = db.getMeta(key(user));
  return stored ? [stored] : [];
}

function member(db:NewsroomDatabase,rule:OversightRule) {
  const settings=db.getRow('settings','singleton')?.d;
  const user=db.getRow('users',rule.supervisor)?.d as User|undefined;
  const departments=departmentsOf(settings);
  return !!user?.isActive && !user.deletedAt && user.role!=='SUPER_ADMIN' &&
    findDepartmentId(user,departments)===rule.observerDepartment && !!user.stationId &&
    stationsOf(settings).some(s=>s.id===user.stationId) &&
    departmentsAtStation(user.stationId,departments).some(d=>d.id===rule.observerDepartment);
}

/** Once a module is delegated, removing it or suspending membership fails closed.
 * Unconfigured accounts and modules keep the existing administrative policy. */
export function reportOversight(db:NewsroomDatabase,auth:AuthContext,source:ManagementSource):EffectiveOversight|null {
  const raw=db.getMeta(key(auth.user.id));
  if(!raw)return null;
  const rule:OversightRule & {covered:ManagementSource[]}=JSON.parse(raw);
  if(!rule.covered.includes(source))return null;
  const settings=db.getRow('settings','singleton')?.d;
  const departments=departmentsOf(settings);
  const stations=stationsOf(settings);
  const boundary=hasStationScopeRestriction(auth.user) ? stationScope(stations,auth.user,stationGroupsOf(settings)) : null;
  const active=rule.enabled && rule.supervisor===auth.user.id && rule.sources.includes(source) && member(db,rule);
  const effective=active ? stations.map(s=>s.id).filter(s=>rule.stations.includes(s)&&
    (!boundary||boundary.has(s))&&moduleAllowed(auth,'reports',s)) : [];
  const permitted=new Map(effective.map(s=>[s,new Set(departmentsAtStation(s,departments).map(d=>d.id)
    .filter(d=>!rule.departments.length||rule.departments.includes(d)))]));
  return {...rule,stations:effective,active:active&&effective.length>0,exportable:active&&rule.exportable,
    annotate:active&&rule.annotate,allows:(s,d)=>!!s&&permitted.has(s)&&
      (d?permitted.get(s)!.has(d):!rule.departments.length)};
}

export function reportOversightRouter(db:NewsroomDatabase){
  const router=Router();
  router.use((req,res,next)=>{
    res.setHeader('Cache-Control','private, no-store');
    if(req.auth?.user.role!=='SUPER_ADMIN'|| !req.auth.can('users.manage_roles_permissions')) {
      res.status(403).json({error:'إدارة الإشراف الوظيفي تتطلب صلاحية مدير النظام.'});return;
    }
    next();
  });
  router.get('/:userId',(req,res)=>{
    const raw=db.getMeta(key(req.params.userId));
    const rule:OversightRule|null=raw ? JSON.parse(raw) : null;
    res.json({data:rule&&{...rule,member:member(db,rule)}});
  });
  router.post('/',(req,res)=>{
    const input=schema.safeParse(req.body);
    if(!input.success){res.status(400).json({error:'اختر المشرف وقسم المتابعة والمحطات والوحدات.'});return;}
    const actor=req.auth!.user;
    const payload=input.data;
    const result=db.transaction(()=>{
      const raw=db.lockMeta(key(payload.supervisor),'');
      const current: (OversightRule & {covered:ManagementSource[]})|null=raw?JSON.parse(raw):null;
      if((current?.version??0)!==payload.version)return 'conflict';
      const settings=db.getRow('settings','singleton')?.d;
      const departments=departmentsOf(settings);
      const rule={...payload,id:payload.supervisor,version:payload.version+1,stations:[...new Set(payload.stations)],
        departments:[...new Set(payload.departments)],sources:[...new Set(payload.sources)],
        covered:[...new Set([...(current?.covered??[]),...payload.sources])]};
      if(!rule.enabled){
        if(!current)return 'invalid';
        Object.assign(rule,current,{enabled:false,version:payload.version+1});
      }else if(!member(db,rule)||!rule.stations.every(s=>stationsOf(settings).some(item=>item.id===s))||
        !rule.departments.every(d=>rule.stations.some(s=>departmentsAtStation(s,departments).some(item=>item.id===d))))return 'invalid';
      db.setMeta(key(payload.supervisor),JSON.stringify(rule));
      recordAuditEntry(db,actor,'REPORT_OVERSIGHT_CHANGED','USER',rule.supervisor,'SECURITY',
        JSON.stringify({version:rule.version,enabled:rule.enabled,department:rule.observerDepartment,
          stations:rule.stations,departments:rule.departments,sources:rule.sources,exportable:rule.exportable,annotate:rule.annotate}));
      return rule;
    });
    if(result==='conflict'){res.status(409).json({error:'تغيّر التفويض. أعد فتح الحساب لمراجعة النطاق الجديد.'});return;}
    if(result==='invalid'){res.status(400).json({error:'تحقّق من عضوية المشرف في قسم المتابعة ومن نطاق المحطات والأقسام.'});return;}
    res.json({data:{...result,member:member(db,result)}});
  });
  return router;
}
