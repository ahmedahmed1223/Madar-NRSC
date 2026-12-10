import { isDeepStrictEqual } from 'node:util';
import type { CollectionName,EntityRow,SyncOp } from '../shared/collections';
import type { CardLogEntry,ProductionCard } from '../shared/productionCards';
import type { AuthContext } from './auth';
import { stampCard } from './cards';
import type { NewsroomDatabase } from './db';
import { moduleAllowsRecord } from './moduleAccess';
import { POLICIES } from './policy';

const isPartial=(e:CardLogEntry|undefined)=>!!e&&(e.delivery==='PARTIAL'||!!e.partialReview);
const log=(value:unknown):CardLogEntry[]=>{
  const entries=(value as ProductionCard|undefined)?.log;
  return Array.isArray(entries)?entries:[];
};
const json=(value:unknown)=>value===undefined?value:JSON.parse(JSON.stringify(value));
const same=(a:unknown,b:unknown)=>isDeepStrictEqual(json(a),json(b));
const shape=(value:ProductionCard)=>{
  const {log:_log,updatedAt:_updatedAt,...fields}=value;
  return fields;
};

/** A narrow classifier; ordinary card writes do not enter the partial receipt path. */
export function cardPartialAppend(base:ProductionCard|undefined,op:SyncOp):CardLogEntry|undefined {
  if(!base||op.c!=='productionCards'||op.op!=='upsert'||!op.d||typeof op.d!=='object')return;
  const sent=op.d as ProductionCard;
  const previous=log(base), submitted=log(sent);
  if(submitted.length!==previous.length+1||!same(previous,submitted.slice(0,-1))||
    !same(shape(base),shape(sent)))return;
  const next=submitted.at(-1);
  if(isPartial(next)&&!previous.some(e=>e?.id===next?.id))return next;
}

export function cardPartialBase(db:NewsroomDatabase,op:SyncOp,current?:EntityRow|null):ProductionCard|undefined {
  if(op.c!=='productionCards'||op.op!=='upsert'||typeof op.baseV!=='number')return;
  const row=current??db.getRow('productionCards',op.id);
  if(!row?.d)return;
  return (row.v===op.baseV?row.d:db.getHistoryVersion('productionCards',op.id,op.baseV)) as ProductionCard|undefined;
}

/**
 * A card reader without media.view receives a redacted card. Restore only the server-owned
 * attachment references and prior log entries before classifying/merging a later write, so
 * an unrelated edit does not erase them and partial-delivery receipts remain replayable.
 */
export function restoreHiddenCardMedia(base:ProductionCard|undefined,op:SyncOp):SyncOp {
  if(!base||op.c!=='productionCards'||op.op!=='upsert'||!op.d||typeof op.d!=='object')return op;
  const sent=op.d as ProductionCard;
  const oldLog=log(base),submitted=log(sent);
  return {...op,d:{...sent,mediaIds:base.mediaIds||[],log:[...oldLog,...submitted.slice(oldLog.length)]}};
}

type Replay='none'|'conflict'|'forbidden'|'match';
type Authority={
  auth:AuthContext;current:EntityRow;base:ProductionCard;op:SyncOp;
  list:(collection:CollectionName)=>any[];
  lookup:(collection:CollectionName,id:string)=>any;
  visible:boolean;
};
const content=(entry:CardLogEntry)=>{
  const {byId:_id,byName:_name,stationId:_station,at:_at,...payload}=entry;
  return payload;
};

/** Resolve collisions against canonical content, never an ID alone. No writes occur here. */
export function verifyCardPartialReplay({auth,current,base,op,list,lookup,visible}:Authority):Replay {
  const recorded=log(current.d), historical=log(base), submitted=log(op.d);
  const baseById=new Map(historical.map(entry=>[entry?.id,entry]));
  const priorById=new Map(recorded.map(entry=>[entry?.id,entry]));
  // Stale merge also drops changes to old log entries. Never turn a changed partial into a success.
  const alteredHistory=historical.some(entry=>isPartial(entry)&&!same(entry,submitted.find(next=>next?.id===entry.id)));
  const collisions=submitted.filter(entry=>entry&& !baseById.has(entry.id) && priorById.has(entry.id) &&
    (isPartial(entry)||isPartial(priorById.get(entry.id))));
  if(!collisions.length&&!alteredHistory)return 'none';
  if(!visible||current.deleted||current.d.deletedAt||!moduleAllowsRecord(auth,'assignments','productionCards',current.d,lookup))return 'forbidden';
  if(alteredHistory)return 'conflict';
  const entry=cardPartialAppend(base,op);
  if(!entry||collisions.length!==1||entry.id!==collisions[0].id)return 'conflict';
  const committed=priorById.get(entry.id)!;
  if(!isPartial(committed))return 'conflict';
  if(committed.byId!==auth.user.id)return 'forbidden';

  // Re-run today's append policy with just this old entry removed. In particular,
  // a transfer/revoke or completed step does not authorize replay from read access.
  const before={...current.d,log:recorded.filter(item=>item.id!==entry.id)} as ProductionCard;
  const after={...before,log:[...before.log!,entry]};
  if(POLICIES.productionCards({auth,collection:'productionCards',kind:'update',before,after,list}))return 'forbidden';
  const stamped=stampCard(before,after,auth.user,new Map(),[],false).log?.find(item=>item.id===entry.id);
  return stamped&&same(content(stamped),content(committed))?'match':'conflict';
}
