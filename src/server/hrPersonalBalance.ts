import type { NewsroomDatabase } from './db';
import type { HrLeavePolicy,HrLeaveType,HrPersonalBalanceRow } from '../shared/hrLeavePolicy';
import type { LeaveRequest } from '../shared/rosterLeaves';
import { readHrLedger } from './hrLedger';

/** Only call with the authenticated account's active scope and its own request history.
 * Ledger posts remain canonical; pending requests are a separate estimate, never a reservation. */
export function personalBalanceRow(db:NewsroomDatabase,userId:string,policy:HrLeavePolicy,type:HrLeaveType,requests:readonly LeaveRequest[]):HrPersonalBalanceRow {
  const pending=requests.reduce((amount,row)=>{
    const charge=row.hrPolicy;
    return row.status==='PENDING'&&charge?.stationId===policy.stationId&&charge.departmentId===policy.departmentId&&
      charge.typeId===type.id&&charge.periodFrom===policy.periodFrom&&charge.unit===type.unit&&Number.isSafeInteger(charge.amount)&&charge.amount>=0?
      amount+charge.amount:amount;
  },0);
  if(type.unit==='NONE')return {typeId:type.id,label:type.label,unit:type.unit,available:null,used:null,pending,estimatedAfterPending:null};
  const ledger=readHrLedger(db,{stationId:policy.stationId,departmentId:policy.departmentId,userId,typeId:type.id,periodFrom:policy.periodFrom},type.unit);
  const available=ledger.unit===type.unit&&Number.isSafeInteger(ledger.balance)?ledger.balance:null;
  const net=ledger.entries.reduce((sum,row)=>row.kind==='CONSUME'||row.kind==='REVERSE'?sum-row.amount:sum,0);
  const used=available!==null&&Number.isSafeInteger(net)&&net>=0?net:null;
  return {typeId:type.id,label:type.label,unit:type.unit,available,used,pending,estimatedAfterPending:available!==null&&Number.isSafeInteger(available-pending)?available-pending:null};
}
