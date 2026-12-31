import { createHash } from 'node:crypto';
import type { NewsroomDatabase } from './db';
import type { AuthContext } from './auth';
import type { User } from '../types';
import { departmentIdOf, departmentsOf } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import { hrAllowed } from './hrAccess';
import type { HrScope } from '../shared/hrLeavePolicy';

type Affiliation = HrScope & { recordedAt: string;kind?: "observed_before_change"|"effective_change" };
type Profile = { revision: number; skills: string[]; affiliations: Affiliation[];affiliationsPartial?:boolean;skillsRecorded?:boolean };
const profileKey = (id:string) => 'hr:profile:v1:' + createHash('sha256').update(id).digest('hex');
/** This private projection never copies account emails, phone, login/presence, or credentials. */
export function hrPeople(db:NewsroomDatabase,auth:AuthContext,scope:HrScope) {
  const departments=departmentsOf(db.getRow('settings','singleton')?.d);
  return db.listCollection('users',{stationId:scope.stationId}).map(r=>r.d as User)
    .filter(u=>u.isActive&&!u.deletedAt&&u.stationId===scope.stationId&&departmentIdOf(u,departments)===scope.departmentId &&
      (auth.user.role==='SUPER_ADMIN'||!['SUPER_ADMIN','ADMIN'].includes(u.role)||u.id===auth.user.id));
}
function profile(raw:string|null|undefined):Profile {
  return raw ? JSON.parse(raw) : {revision:0,skills:[],affiliations:[]};
}
export function employeeProfiles(db:NewsroomDatabase,auth:AuthContext,scope:HrScope,people:User[]) {
  const entries=db.metadataForKeys(people.map(u=>profileKey(u.id)));
  const settings=db.getRow('settings','singleton')?.d;
  const stations=stationsOf(settings),departments=departmentsOf(settings);
  return people.map(user=>{
    const current=profile(entries.get(profileKey(user.id)));
    return {id:user.id,name:user.fullName,jobTitle:user.jobTitle,staffId:user.staffId,
      stationId:scope.stationId,departmentId:scope.departmentId,skills:current.skills,profileRevision:current.revision,
      affiliations:current.affiliations.filter(item=>hrAllowed(db,auth,item,'hr.view')).map(item=>({...item,stationName:stations.find(s=>s.id===item.stationId)?.name,departmentName:departments.find(d=>d.id===item.departmentId)?.name})),affiliationsPartial:current.affiliationsPartial===true};
  });
}
export function saveHrProfile(db:NewsroomDatabase,scope:HrScope,userId:string,revision:number,skills:string[]) {
  const key=profileKey(userId), before=profile(db.lockMeta(key,''));
  if(before.revision!==revision)return null;
  const prior=before.affiliations.at(-1);
  // Observations start with explicit HR recording, not guessed employment dates.
  const affiliations=prior?.stationId===scope.stationId&&prior.departmentId===scope.departmentId?before.affiliations:
    [...before.affiliations,{...scope,recordedAt:new Date().toISOString()}];
  if(affiliations.length>500)return null;
  const next={...before,revision:revision+1,skills,skillsRecorded:true,affiliations};
  db.setMeta(key,JSON.stringify(next));
  return next;
}

/** A known empty skill set is different from an unrecorded profile. Only the
 * aggregate qualification calculation receives these records. */
export function hrSkillProfiles(db:NewsroomDatabase,ids:string[]) {
  const entries=db.metadataForKeys(ids.map(profileKey));
  return new Map(ids.map(id=>{const p=profile(entries.get(profileKey(id)));return [id,(p.skillsRecorded??(p.revision>0&&!p.affiliations.some(a=>a.kind)))?new Set(p.skills):null] as const;}));
}

/** Called only with the canonical accepted account mutation in its transaction.
 * A prior association is an observation at the change instant, not a retroactive employment start. */
export function recordHrAffiliationChange(db:NewsroomDatabase,before:User|undefined,after:User) {
  const departments=departmentsOf(db.getRow('settings','singleton')?.d);
  const scope=(user:User|undefined)=>user?.stationId&&departmentIdOf(user,departments)?{stationId:user.stationId,departmentId:departmentIdOf(user,departments)}:null;
  const previous=scope(before),next=scope(after);
  if(JSON.stringify(previous)===JSON.stringify(next)||!next)return;
  const key=profileKey(after.id), current=profile(db.lockMeta(key,''));
  const now=new Date().toISOString(),last=current.affiliations.at(-1);
  const additions:Affiliation[]=[];
  if(previous&&(!last||last.stationId!==previous.stationId||last.departmentId!==previous.departmentId))
    additions.push({...previous,kind:'observed_before_change',recordedAt:now});
  additions.push({...next,kind:'effective_change',recordedAt:now});
  const all=[...current.affiliations,...additions];
  db.setMeta(key,JSON.stringify({...current,revision:current.revision+1,
    skillsRecorded:current.skillsRecorded??current.revision>0,affiliations:all.slice(-500),affiliationsPartial:current.affiliationsPartial||all.length>500}));
}
