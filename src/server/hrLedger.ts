import { createHash } from 'node:crypto';
import type { NewsroomDatabase } from './db';
import type { HrLeaveCharge, HrLeavePolicy, HrLedger, HrLedgerEntry, HrLedgerKind, HrScope } from '../shared/hrLeavePolicy';

export type LedgerKey = HrScope & { userId: string; typeId: string; periodFrom: string };
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const policyKey = (scope: HrScope) => 'hr:leave:policies:v1:' + hash([scope.stationId,scope.departmentId]);
const accountKey = (scope: LedgerKey) => 'hr:leave:account:v1:' + hash([scope.stationId,scope.departmentId,scope.userId,scope.typeId,scope.periodFrom]);
const unknown = (unit: HrLedger['unit']): HrLedger => ({ revision: 0, balance: null, entries: [], unit });
export function hrPolicies(db: NewsroomDatabase, scope: HrScope, lock = false): HrLeavePolicy[] {
  return JSON.parse((lock ? db.lockMeta(policyKey(scope),'[]') : db.getMeta(policyKey(scope))) ?? '[]');
}
export function saveHrPolicies(db: NewsroomDatabase, scope: HrScope, rows: HrLeavePolicy[]) {
  db.setMeta(policyKey(scope),JSON.stringify(rows));
}
export function hrPolicyForPeriod(policies: HrLeavePolicy[], periodFrom: string) {
  return policies.filter(row => row.periodFrom === periodFrom).at(-1);
}
export function hrPolicyForDate(policies: HrLeavePolicy[], day: string) {
  return policies.filter(row => row.periodFrom <= day && row.periodTo >= day).at(-1);
}
export function readHrLedger(db: NewsroomDatabase, key: LedgerKey, unit: HrLedger['unit'], lock = false): HrLedger {
  const raw = lock ? db.lockMeta(accountKey(key), JSON.stringify(unknown(unit))) : db.getMeta(accountKey(key));
  return raw ? JSON.parse(raw) : unknown(unit);
}

type Posting = Pick<HrLedgerEntry,'operationId'|'kind'|'amount'|'sourceId'>;
type PostingResult = { ledger: HrLedger; replay: boolean } | { error: string };

/** Caller holds the surrounding transaction. One bounded account per defined period;
 * no global ledger scans or cached balance inference for historical data. */
export function appendHrPosting(db: NewsroomDatabase, key: LedgerKey, unit: HrLedger['unit'], posting: Posting,
  actor: string, allowNegative: boolean, revision?: number): PostingResult {
  const before = readHrLedger(db,key,unit,true);
  const replay = before.entries.find(e => e.operationId === posting.operationId);
  if (replay) return replay.kind === posting.kind && replay.amount === posting.amount && replay.sourceId === posting.sourceId
    ? { ledger: before, replay: true } : { error: 'معرّف العملية مستخدم لعملية مختلفة.' };
  if (revision !== undefined && revision !== before.revision) return { error: 'تغيّر الرصيد؛ حدّث الصفحة قبل التأكيد.' };
  if (!unit || unit === 'NONE' || before.unit !== unit || before.entries.length >= 2500 || !Number.isSafeInteger(posting.amount) ||
      Math.abs(posting.amount) > 10_000_000) return { error: 'حساب الرصيد غير صالح أو بلغ حد الفترة.' };
  if (posting.kind === 'OPENING' ? before.balance !== null || posting.amount < 0 : before.balance === null)
    return { error: 'حدّد رصيدًا افتتاحيًا صريحًا أولًا؛ لا يُفترض الرصيد السابق صفرًا.' };
  const balance = (before.balance ?? 0) + posting.amount;
  if (!Number.isSafeInteger(balance) || !allowNegative && balance < 0)
    return { error: 'الرصيد غير كافٍ لهذه العملية.' };
  const entry: HrLedgerEntry = { ...posting, actorId: actor, at: new Date().toISOString() };
  const next = { revision: before.revision + 1, unit, balance, entries: [...before.entries,entry] };
  db.setMeta(accountKey(key),JSON.stringify(next));
  return { ledger: next, replay: false };
}

/** Called inside the existing roster leave decision transaction. No new request
 * object is created; debit and any later reversal refer to its original id. */
export function postApprovedLeave(db: NewsroomDatabase, charge: HrLeaveCharge, userId: string, leaveId: string,
  actorId: string, kind: Extract<HrLedgerKind,'CONSUME'|'REVERSE'>): string | null {
  if (charge.unit === 'NONE' || charge.amount === 0) return null;
  const key = { stationId: charge.stationId, departmentId: charge.departmentId, userId,
    typeId: charge.typeId, periodFrom: charge.periodFrom };
  if (kind === 'REVERSE') {
    const current = readHrLedger(db,key,charge.unit,true);
    if (!current.entries.some(e => e.kind === 'CONSUME' && e.sourceId === leaveId && e.amount === -charge.amount))
      return 'لم يُعثر على قيد الإجازة الأصلي؛ لا يمكن اختلاق رصيد.';
  }
  const result = appendHrPosting(db,key,charge.unit,{ operationId: kind.toLowerCase() + ':' + leaveId,
    kind, sourceId: leaveId, amount: kind === 'CONSUME' ? -charge.amount : charge.amount }, actorId, kind==='REVERSE'||charge.allowNegative);
  return 'error' in result ? result.error : null;
}

/** Caller holds a transaction. Read/lock both accounts in deterministic order,
 * validate both before posting and abort the transaction on any unexpected failure. */
export function transferHrBalance(db:NewsroomDatabase,source:LedgerKey,target:LedgerKey,unit:HrLedger['unit'],
  revisions:[number,number],operationId:string,amount:number,actorId:string) {
  const sourceKey=accountKey(source), targetKey=accountKey(target);
  if(sourceKey===targetKey||!unit||unit==='NONE'||amount<=0||!Number.isSafeInteger(amount))return {error:'عملية ترحيل غير صالحة.'};
  const accounts=new Map([source,target].sort((a,b)=>accountKey(a).localeCompare(accountKey(b))).map(key=>[accountKey(key),readHrLedger(db,key,unit,true)]));
  const src=accounts.get(sourceKey)!, dst=accounts.get(targetKey)!;
  const token='transfer:'+operationId;
  const out=src.entries.find(e=>e.operationId===token), into=dst.entries.find(e=>e.operationId===token);
  if(out||into)return out?.kind==='TRANSFER_OUT'&&into?.kind==='TRANSFER_IN'&&out.amount===-amount&&into.amount===amount&&
    out.sourceId===target.periodFrom&&into.sourceId===source.periodFrom?{source:src,target:dst,replay:true}:{error:'معرف ترحيل مستخدم مسبقًا.'};
  if(src.revision!==revisions[0]||dst.revision!==revisions[1])return {error:'تغير أحد الرصيدين؛ راجع القيود أولًا.'};
  if(src.unit!==unit||dst.unit!==unit||src.balance===null||dst.balance===null||src.balance<amount||
    src.entries.length>=2500||dst.entries.length>=2500||!Number.isSafeInteger(dst.balance+amount))return {error:'تأكد من الرصيدين الافتتاحيين والكفاية ووحدة الرصيد.'};
  const debit=appendHrPosting(db,source,unit,{operationId:token,kind:'TRANSFER_OUT',amount:-amount,sourceId:target.periodFrom},actorId,false,revisions[0]);
  const credit=appendHrPosting(db,target,unit,{operationId:token,kind:'TRANSFER_IN',amount,sourceId:source.periodFrom},actorId,true,revisions[1]);
  if('error'in debit||'error'in credit)throw new Error('HR transfer transaction could not complete');
  return {source:debit.ledger,target:credit.ledger,replay:false};
}
