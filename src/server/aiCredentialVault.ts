import { createHash, randomUUID } from 'node:crypto';
import { currentBusinessActor,type AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import { AI_PROVIDERS,type AiProvider } from './config';
import type { NewsroomDatabase } from './db';
import { AI_VAULT_CREDENTIALS,mutateAiVaultEnvelope,readAiVaultEnvelope } from './storedSecrets';

export { AI_VAULT_CREDENTIALS };
export const AI_VAULT_REGISTRY='integrations.aiGateway.credentialRegistry.v1';
const MAX_PROFILES=64;
const PROFILE_ID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const TOKEN=/^[a-f0-9]{64}$/;
type Binding={userId:string;sessionId:string;databaseId:string};
type Action='create'|'rotate'|'revoke'|'configure'|'pause'|'resume';
type Grant=(actor:AuthContext,action:'inspect'|Action)=>boolean;
export type AiCredentialPurpose='copilot'|'provider-check';
export type AiCredentialScope='newsroom'|'programmes'|'system-admin';
type Profile={id:string;provider:AiProvider;name:string;purpose:AiCredentialPurpose;scopes:AiCredentialScope[];state:'active'|'paused'|'revoked';revision:number;updatedAt:string};
type Registry={dbId:string;revision:number;profiles:Profile[];selected:Record<string,string|null>};
type Envelope={dbId:string;revision:number;secrets:Record<string,string>};
type Input=({action:'create';provider:AiProvider;secret:string;name:string;purpose:AiCredentialPurpose;scopes:AiCredentialScope[];selected:boolean}|{action:'rotate';id:string;secret:string}|{action:'revoke'|'pause'|'resume';id:string}|{action:'configure';id:string;name:string;purpose:AiCredentialPurpose;scopes:AiCredentialScope[];selected:boolean}) & {expectedVersion:string};
type Failure='forbidden'|'invalid'|'stale'|'not-found'|'encryption-required'|'unavailable'|'capacity';
type Result={kind:'ready';version:string;profiles:Profile[];selected:Record<string,string|null>;storageEncryption:boolean}|{kind:Failure};
class Rejected extends Error {constructor(readonly kind:Failure){super('AI vault operation rejected');}}
const abort=(kind:Failure):never=>{throw new Rejected(kind);};
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const provider=(value:unknown):value is AiProvider=>AI_PROVIDERS.some(item=>item===value);
const purpose=(value:unknown):value is AiCredentialPurpose=>value==='copilot'||value==='provider-check';
const scope=(value:unknown):value is AiCredentialScope=>value==='newsroom'||value==='programmes'||value==='system-admin';
const profileScopes=(value:unknown,purposeValue:AiCredentialPurpose):value is AiCredentialScope[]=>Array.isArray(value)&&value.length>0&&value.length<=2&&new Set(value).size===value.length&&value.every(scope)&&
  (purposeValue==='copilot'?value.every(item=>item==='newsroom'||item==='programmes'):value.length===1&&value[0]==='system-admin');
const selectionKey=(providerValue:AiProvider,purposeValue:AiCredentialPurpose)=>providerValue+':'+purposeValue;
const validSecret=(value:unknown):value is string=>typeof value==='string'&&/^[\x21-\x7e]{8,512}$/.test(value);
const revision=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<Number.MAX_SAFE_INTEGER;
const timestamp=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value));
function registry(raw:string|null,dbId:string):Registry {
  if(raw===null)return {dbId,revision:0,profiles:[],selected:{}};
  const obj=JSON.parse(raw);
  if(!object(obj)||obj.dbId!==dbId||!revision(obj.revision)||!Array.isArray(obj.profiles)||obj.profiles.length>MAX_PROFILES) return abort('unavailable');
  const seen=new Set<string>();
  const profiles=obj.profiles.map((item):Profile=>{
    if(!object(item)||typeof item.id!=='string'||!PROFILE_ID.test(item.id)||seen.has(item.id)||!provider(item.provider)||
       (item.state!=='active'&&item.state!=='paused'&&item.state!=='revoked')||!revision(item.revision)||!item.revision||!timestamp(item.updatedAt))return abort('unavailable');
    seen.add(item.id);
    const legacyPurpose:AiCredentialPurpose='copilot';
    const profilePurpose=item.purpose===undefined?legacyPurpose:item.purpose;
    const profileScopesValue=item.scopes===undefined?['newsroom','programmes']:item.scopes;
    const profileName=item.name===undefined?('مرجع '+item.provider):item.name;
    if(!purpose(profilePurpose)||!profileScopes(profileScopesValue,profilePurpose)||typeof profileName!=='string'||profileName.trim().length<2||profileName.length>80)return abort('unavailable');
    return {id:item.id,provider:item.provider,name:profileName,purpose:profilePurpose,scopes:[...profileScopesValue],state:item.state,revision:item.revision,updatedAt:item.updatedAt};
  });
  const selectedRaw=obj.selected===undefined?{}:obj.selected;
  if(!object(selectedRaw)||Object.keys(selectedRaw).some(key=>!AI_PROVIDERS.some(id=>key===selectionKey(id,'copilot')||key===selectionKey(id,'provider-check'))) )return abort('unavailable');
  const selected:Record<string,string|null>={};
  for(const [key,id] of Object.entries(selectedRaw)){
    if(id!==null&&(typeof id!=='string'||!PROFILE_ID.test(id)||!profiles.some(profile=>profile.id===id&&profile.state==='active'&&selectionKey(profile.provider,profile.purpose)===key)))return abort('unavailable');
    selected[key]=id as string|null;
  }
  return {dbId,revision:obj.revision,profiles,selected};
}
function envelope(raw:string|null,state:Registry):Envelope {
  if(raw===null&&state.revision===0&&state.profiles.length===0)return {dbId:state.dbId,revision:0,secrets:{}};
  if(!raw)return abort('unavailable');
  const entry=JSON.parse(raw);
  if(!object(entry)||entry.dbId!==state.dbId||entry.revision!==state.revision||!object(entry.secrets))return abort('unavailable');
  const active=new Set(state.profiles.filter(p=>p.state!=='revoked').map(p=>p.id));
  const entries=Object.entries(entry.secrets);
  if(entries.length!==active.size||entries.some(([id,key])=>!active.has(id)||!validSecret(key)))return abort('unavailable');
  return {dbId:state.dbId,revision:state.revision,secrets:Object.fromEntries(entries) as Record<string,string>};
}
function authorized(db:NewsroomDatabase,binding:Binding,grant:Grant|undefined,action:'inspect'|Action,lock=false) {
  if(!grant||!binding.userId||!binding.sessionId||!binding.databaseId||db.getMeta('db_id')!==binding.databaseId)return abort('forbidden');
  const current=currentBusinessActor(db,binding,lock);
  if(!current||(current.user.role!=='ADMIN'&&current.user.role!=='SUPER_ADMIN')||!current.can('system.settings')||
    grant(current,action)!==true)return abort('forbidden');
  return current;
}
function version(db:NewsroomDatabase,state:Registry) {
  // Restore preserves logical installation ID and can roll the local counter back;
  // the repository's tombstone floor is raised on restore to fence old views.
  return createHash('sha256').update(JSON.stringify([state.dbId,db.tombstoneFloor(),state.revision])).digest('hex');
}
function project(db:NewsroomDatabase,state:Registry):Result {
  return {kind:'ready',version:version(db,state),profiles:state.profiles,selected:state.selected,storageEncryption:db.hasStoredSecretsEncryption()};
}
function parseInput(raw:unknown):Input {
  if(!object(raw)||typeof raw.expectedVersion!=='string'||!TOKEN.test(raw.expectedVersion))return abort('invalid');
  const {action,expectedVersion}=raw;
  const keys=Object.keys(raw);
  if(action==='create'&&keys.every(key=>['action','expectedVersion','provider','secret','name','purpose','scopes','selected'].includes(key))&&provider(raw.provider)&&validSecret(raw.secret)){
    const name=raw.name===undefined?'مرجع '+raw.provider:raw.name;
    const profilePurpose=raw.purpose===undefined?'copilot':raw.purpose;
    const profileScopeList=raw.scopes===undefined?['newsroom','programmes']:raw.scopes;
    const selected=raw.selected===undefined?false:raw.selected;
    if(typeof name==='string'&&name.trim().length>=2&&name.length<=80&&purpose(profilePurpose)&&profileScopes(profileScopeList,profilePurpose)&&typeof selected==='boolean')
      return {action,expectedVersion,provider:raw.provider,secret:raw.secret,name:name.trim(),purpose:profilePurpose,scopes:[...profileScopeList],selected};
  }
  if(action==='configure'&&keys.every(key=>['action','expectedVersion','id','name','purpose','scopes','selected'].includes(key))&&typeof raw.id==='string'&&PROFILE_ID.test(raw.id)&&
    typeof raw.name==='string'&&raw.name.trim().length>=2&&raw.name.length<=80&&purpose(raw.purpose)&&profileScopes(raw.scopes,raw.purpose)&&typeof raw.selected==='boolean')
    return {action,expectedVersion,id:raw.id,name:raw.name.trim(),purpose:raw.purpose,scopes:[...raw.scopes],selected:raw.selected};
  if(typeof raw.id!=='string'||!PROFILE_ID.test(raw.id))return abort('invalid');
  if(action==='rotate'&&keys.every(key=>['action','expectedVersion','id','secret'].includes(key))&&validSecret(raw.secret))
    return {action,expectedVersion,id:raw.id,secret:raw.secret};
  if((action==='revoke'||action==='pause'||action==='resume')&&keys.every(key=>['action','expectedVersion','id'].includes(key)))return {action,expectedVersion,id:raw.id};
  return abort('invalid');
}
const errorResult=(err:unknown):Result=>({kind:err instanceof Rejected?err.kind:'unavailable'});

/** Metadata view; never reads or decrypts the separate credential envelope. */
export function readAiVaultMetadata(db:NewsroomDatabase,binding:Binding,grant:Grant|undefined):Result {
  try {
    authorized(db,binding,grant,'inspect');
    return project(db,registry(db.getMeta(AI_VAULT_REGISTRY),binding.databaseId));
  } catch(err){return errorResult(err);}
}

/** Internal entry point. The server grant is action-specific and must remain valid after the CAS lock.
 * Secrets are consumed only inside an existing transaction and never returned, logged or used for network requests.
 */
export function changeAiVault(db:NewsroomDatabase,binding:Binding,grant:Grant|undefined,raw:unknown):Result {
  const action=object(raw)&&(raw.action==='create'||raw.action==='rotate'||raw.action==='revoke'||raw.action==='configure'||raw.action==='pause'||raw.action==='resume')?raw.action:null;
  try {
    return db.transaction(()=>{
      const actor=authorized(db,binding,grant,action??'inspect',true);
      if(!action)return abort('invalid');
      if(!db.hasStoredSecretsEncryption())return abort('encryption-required');
      const input=parseInput(raw);
      const initial=registry(db.getMeta(AI_VAULT_REGISTRY),binding.databaseId);
      if(version(db,initial)!==input.expectedVersion)return abort('stale');
      const locked=registry(db.lockMeta(AI_VAULT_REGISTRY,JSON.stringify(initial)),binding.databaseId);
      if(version(db,locked)!==input.expectedVersion)return abort('stale');
      if(grant?.(actor,action)!==true)return abort('forbidden');
      const id=input.action==='create'?randomUUID():input.id;
      const prior=locked.profiles.find(p=>p.id===id);
      if(input.action==='create'&&locked.profiles.length>=MAX_PROFILES)return abort('capacity');
      if(input.action!=='create'&&(!prior||prior.state==='revoked'||
         ((input.action==='pause'||input.action==='configure')&&prior.state!=='active')||
         (input.action==='resume'&&prior.state!=='paused')))return abort('not-found');
      if(!revision(locked.revision+1)||!revision((prior?.revision??0)+1))return abort('unavailable');
      const profile:Profile={id,provider:input.action==='create'?input.provider:prior!.provider,
        name:input.action==='create'||input.action==='configure'?input.name:prior!.name,
        purpose:input.action==='create'||input.action==='configure'?input.purpose:prior!.purpose,
        scopes:input.action==='create'||input.action==='configure'?input.scopes:prior!.scopes,
        state:input.action==='revoke'?'revoked':input.action==='pause'?'paused':input.action==='rotate'?prior!.state:'active',
        revision:(prior?.revision??0)+1,updatedAt:new Date().toISOString()};
      const selected={...locked.selected};
      const previousKey=prior&&selectionKey(prior.provider,prior.purpose);
      const nextKey=selectionKey(profile.provider,profile.purpose);
      if(previousKey&&previousKey!==nextKey&&selected[previousKey]===id)selected[previousKey]=null;
      if(input.action==='create'&&input.selected)selected[nextKey]=id;
      if(input.action==='configure'){
        if(input.selected)selected[nextKey]=id;
        else if(selected[nextKey]===id)selected[nextKey]=null;
      }
      if((input.action==='revoke'||input.action==='pause')&&selected[nextKey]===id)selected[nextKey]=null;
      const next:Registry={dbId:locked.dbId,revision:locked.revision+1,selected,
        profiles:prior?locked.profiles.map(p=>p.id===id?profile:p):[...locked.profiles,profile]};
      db[mutateAiVaultEnvelope](plain=>{
        const secrets=envelope(plain,locked);
        if(input.action==='revoke')delete secrets.secrets[id];
        else if(input.action==='create'||input.action==='rotate')secrets.secrets[id]=input.secret;
        else if(!secrets.secrets[id])return abort('unavailable');
        return JSON.stringify({...secrets,revision:next.revision});
      });
      db.setMeta(AI_VAULT_REGISTRY,JSON.stringify(next));
      const auditDetails='تغيير إداري على مرجع اتصال الذكاء الاصطناعي؛ الغرض '+profile.purpose+'؛ النطاق '+profile.scopes.join(',')+'؛ '+(selected[nextKey]===id?'محدد للاستخدام':'غير محدد');
      recordAuditEntry(db,actor.user,'AI_CREDENTIAL_'+input.action.toUpperCase(),'aiCredentialProfile',id,'INFO',auditDetails);
      return project(db,next);
    });
  } catch(err){return errorResult(err);}
}

type ManagedModelLookupPin = Readonly<{
  databaseId: string;
  actorId: string;
  profileId: string;
  credentialRevision: number;
  operation: 'model-lookup';
  model: string;
}>;
type ManagedModelLookupPolicy = {
  enabled: boolean;
  authorizeUse?: (actor: AuthContext, pin: ManagedModelLookupPin) => boolean;
};
type ManagedModelLookupHandoff = (pin: Readonly<ManagedModelLookupPin & {provider: 'openai'}>) => true;
type ManagedModelLookupOutcome = {kind: 'disabled' | 'forbidden' | 'stale' | 'unavailable' | 'accepted'};

const MANAGED_LOOKUP_FIELDS = new Set(['databaseId', 'actorId', 'profileId', 'credentialRevision', 'operation', 'model']);
const MANAGED_LOOKUP_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;

/** Dormant selection gate: only hands off a synchronous, opaque lookup pin, not a key or connectivity proof.
 * A future adapter must reauthorize this exact pin at its credential-consumption boundary.
 */
export function authorizeManagedAiModelLookup(
  db: NewsroomDatabase,
  binding: Binding,
  raw: unknown,
  policy: ManagedModelLookupPolicy | undefined,
  handoff: ManagedModelLookupHandoff,
): ManagedModelLookupOutcome {
  if (policy?.enabled !== true) return {kind: 'disabled'};
  try {
    if (!policy.authorizeUse || !object(raw) || Object.keys(raw).some(key => !MANAGED_LOOKUP_FIELDS.has(key)) ||
      !binding.userId || !binding.sessionId || !binding.databaseId ||
      raw.databaseId !== binding.databaseId || raw.actorId !== binding.userId ||
      db.getMeta('db_id') !== binding.databaseId || typeof raw.profileId !== 'string' || !PROFILE_ID.test(raw.profileId) ||
      !revision(raw.credentialRevision) || !raw.credentialRevision || raw.operation !== 'model-lookup' ||
      typeof raw.model !== 'string' || !MANAGED_LOOKUP_MODEL.test(raw.model)) return {kind: 'forbidden'};
    const actor = currentBusinessActor(db,binding);
    const pin: ManagedModelLookupPin = Object.freeze({
      databaseId: binding.databaseId, actorId: binding.userId, profileId: raw.profileId,
      credentialRevision: raw.credentialRevision, operation: raw.operation, model: raw.model,
    });
    if (!actor || policy.authorizeUse(actor,pin) !== true) return {kind: 'forbidden'};
    const profile = registry(db.getMeta(AI_VAULT_REGISTRY),pin.databaseId).profiles.find(item => item.id === pin.profileId);
    if (!profile || profile.state !== 'active' || profile.revision !== pin.credentialRevision) return {kind: 'stale'};
    if (profile.provider !== 'openai' || !db.hasStoredSecretsEncryption()) return {kind: 'unavailable'};
    return {kind: handoff(Object.freeze({...pin,provider:'openai' as const})) === true ? 'accepted' : 'unavailable'};
  } catch {
    return {kind: 'unavailable'};
  }
}

export type CopilotVaultPin = Readonly<{
  databaseId: string;
  provider: AiProvider;
  purpose: AiCredentialPurpose;
  scope: AiCredentialScope;
  profileId: string;
  credentialRevision: number;
  tombstoneFloor: number;
}>;

/** Resolve the selected, purpose- and scope-bound reference before pinning it. */
export function getAiVaultPin(db: NewsroomDatabase, providerValue: AiProvider, purposeValue: AiCredentialPurpose, scopeValue: AiCredentialScope,
  configuredProfileId?: string): CopilotVaultPin | undefined {
  if (db.maintenance.paused || !db.hasStoredSecretsEncryption()) return;
  try {
    const databaseId = db.getMeta('db_id');
    if (!databaseId) return;
    const tombstoneFloor = db.tombstoneFloor();
    const state=registry(db.getMeta(AI_VAULT_REGISTRY), databaseId);
    const key=selectionKey(providerValue,purposeValue);
    const configured=state.selected[key]===undefined?configuredProfileId:state.selected[key]??undefined;
    if(!configured||!PROFILE_ID.test(configured))return;
    const profile = state.profiles.find(item => item.id === configured);
    if (profile?.provider === providerValue && profile.purpose===purposeValue && profile.scopes.includes(scopeValue) &&
      profile.state === 'active' && tombstoneFloor === db.tombstoneFloor()) {
      return { databaseId, provider:providerValue,purpose:purposeValue,scope:scopeValue, profileId: profile.id, credentialRevision: profile.revision, tombstoneFloor };
    }
  } catch { /* A missing or unreadable vault is unavailable. */ }
}

/** True when the registry has an explicit choice, including an intentional null/deselection. */
export function hasAiVaultSelection(db:NewsroomDatabase,providerValue:AiProvider,purposeValue:AiCredentialPurpose){
  let raw:string|null=null;
  try{
    const databaseId=db.dbId;
    raw=db.getMeta(AI_VAULT_REGISTRY);
    if(raw===null)return false;
    return Object.hasOwn(registry(raw,databaseId).selected,selectionKey(providerValue,purposeValue));
  }catch{
    // A corrupt non-empty registry is not equivalent to no explicit choice:
    // callers must block environment fallback until an administrator repairs it.
    return true;
  }
}

/** Keep the absence of a managed choice stable through launch of a legacy request. */
export function lockUnmanagedCopilotCredential(db: NewsroomDatabase, providerValue: AiProvider) {
  const databaseId = db.dbId;
  const state = registry(db.lockMeta(AI_VAULT_REGISTRY, JSON.stringify(registry(null, databaseId))), databaseId);
  return !Object.hasOwn(state.selected, selectionKey(providerValue, 'copilot'));
}

/** Backwards-compatible server adapter; explicit registry selection always takes precedence over environment defaults. */
export function getCopilotVaultPin(db: NewsroomDatabase, providerValue: AiProvider, configuredProfileId: string | undefined, scopeValue: 'newsroom'|'programmes'='newsroom') {
  return getAiVaultPin(db,providerValue,'copilot',scopeValue,configuredProfileId);
}

export function matchesCopilotVaultPin(db: NewsroomDatabase, pin: CopilotVaultPin) {
  const current = getAiVaultPin(db, pin.provider,pin.purpose,pin.scope,pin.profileId);
  return current?.databaseId === pin.databaseId && current.provider===pin.provider && current.purpose===pin.purpose &&
    current.scope===pin.scope && current.profileId===pin.profileId && current.tombstoneFloor === pin.tombstoneFloor &&
    current.credentialRevision === pin.credentialRevision;
}

/** Start a pinned credential use under the rotation/revocation lock and release it before awaiting the network. */
function dispatchVaultCredential<T>(
  db: NewsroomDatabase,
  pin: CopilotVaultPin,
  authorize: () => AuthContext | undefined,
  start: (secret: string) => Promise<T>,
  operation: {action: 'AI_CREDENTIAL_USE' | 'AI_CREDENTIAL_CHECK'; details: string},
) {
  try {
    return db.transaction(() => {
      if (!db.lockMeta(AI_VAULT_REGISTRY) || !matchesCopilotVaultPin(db, pin)) return { kind: 'stale' } as const;
      const actor = authorize();
      if (!actor) return { kind: 'forbidden' } as const;
      const locked = registry(db.getMeta(AI_VAULT_REGISTRY), pin.databaseId);
      return db[readAiVaultEnvelope](plain => {
        const secret = envelope(plain, locked).secrets[pin.profileId];
        if (!secret) return { kind: 'unavailable' } as const;
        recordAuditEntry(db, actor.user, operation.action, 'aiCredentialProfile', pin.profileId, 'INFO', operation.details);
        const response = start(secret);
        // Keep a late adapter failure observed even if acknowledging the launch transaction fails.
        void response.catch(() => {});
        return { kind: 'started', response } as const;
      });
    });
  } catch {
    return { kind: 'unavailable' } as const;
  }
}

/** The attempt budget has already committed before the editorial adapter may use the key. */
export function dispatchVaultCopilot(
  db: NewsroomDatabase,
  pin: CopilotVaultPin,
  authorize: () => AuthContext | undefined,
  start: (secret: string) => Promise<unknown>,
) {
  return dispatchVaultCredential(db, pin, authorize, secret => start(secret).then(result => {
    const escaped = JSON.stringify(secret).slice(1, -1);
    if (typeof result === 'string' && (result.includes(secret) || result.includes(escaped))) throw new Error('AI_BAD_RESPONSE');
    return result;
  }), { action: 'AI_CREDENTIAL_USE', details: 'محاولة استخدام مرجع مزوّد في المساعد التحريري' });
}

export function dispatchVaultLookup<T>(
  db: NewsroomDatabase,
  provider: AiProvider,
  pin: CopilotVaultPin,
  authorize: () => AuthContext | undefined,
  start: (secret: string) => Promise<T>,
) {
  if (pin.provider !== provider) return { kind: 'stale' } as const;
  return dispatchVaultCredential(db, pin, authorize, start, {
    action: 'AI_CREDENTIAL_CHECK', details: 'محاولة فحص مرجع اتصال المزوّد',
  });
}
