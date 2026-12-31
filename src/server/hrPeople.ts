import { createHash } from 'node:crypto';
import type { NewsroomDatabase } from './db';
import type { AuthContext } from './auth';
import type { User } from '../types';
import { departmentIdOf, departmentsOf } from '../shared/departments';
import { hrAllowed } from './hrAccess';
import type { HrScope } from '../shared/hrLeavePolicy';

type Affiliation = HrScope & { recordedAt: string };
type Profile = { revision: number; skills: string[]; affiliations: Affiliation[] };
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
  return people.map(user=>{
    const current=profile(entries.get(profileKey(user.id)));
    return {id:user.id,name:user.fullName,jobTitle:user.jobTitle,staffId:user.staffId,
      stationId:scope.stationId,departmentId:scope.departmentId,skills:current.skills,profileRevision:current.revision,
      affiliations:current.affiliations.filter(item=>hrAllowed(db,auth,item,'hr.view'))};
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
  const next={revision:revision+1,skills,affiliations};
  db.setMeta(key,JSON.stringify(next));
  return next;
}

/** A known empty skill set is different from an unrecorded profile. Only the
 * aggregate qualification calculation receives these records. */
export function hrSkillProfiles(db:NewsroomDatabase,ids:string[]) {
  const entries=db.metadataForKeys(ids.map(profileKey));
  return new Map(ids.map(id=>{const p=profile(entries.get(profileKey(id)));return [id,p.revision?new Set(p.skills):null] as const;}));
}
