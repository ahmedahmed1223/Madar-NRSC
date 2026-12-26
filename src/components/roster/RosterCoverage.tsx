import { useState } from 'react';
import { CalendarClock, UserRoundPlus } from 'lucide-react';
import { arabicDate } from '../../shared/dates';
import type { LeaveOffer, LeaveRequest } from '../../shared/rosterLeaves';
import { rosterButton, rosterPrimary, rosterInput } from './RosterPlanEditor';
import { confirmDialog } from '../../services/dialogs';

export type OfferAction = {action:'OFFER';shiftId:string;userId:string;impactRevision?:string}
  | {action:'ACCEPT_OFFER'|'DECLINE_OFFER'|'CANCEL_OFFER';offerId:string};
type Props = { busy:boolean; update:(id:string, payload:OfferAction)=>Promise<void> };
const offerLabels = {PENDING:'بانتظار الرد',ACCEPTED:'وافق على التغطية',DECLINED:'اعتذر',CANCELLED:'أُلغي الترشيح'};
const hours = (s: Pick<LeaveOffer,'date'|'start'|'end'|'label'>) => <>{s.label} · {arabicDate(s.date)} · <bdi className="whitespace-nowrap" dir="ltr">{s.start} – {s.end}</bdi>{s.end < s.start && ' حتى اليوم التالي'}</>;
export function CoverInbox({offers, busy, update}:Props & {offers:LeaveOffer[]}) {
  if (!offers.length) return null;
  return <section aria-label="طلبات التغطية" className="min-w-0 divide-y divide-slate-200 rounded-xl border border-slate-200 px-3 text-sm">
    <h3 className="flex items-center gap-2 py-3 font-bold"><CalendarClock size={17} aria-hidden/>طلبات التغطية</h3>
    {offers.map(o => <div className="grid min-w-0 gap-2 py-3" key={o.id}>
      <strong>{hours(o)}</strong>
      {o.status === 'PENDING' ? <>
        <p>موافقتك مبدئية. راجع جدولك بعد نشر المناوبة.</p>
        <div className="flex flex-wrap gap-2">{(['ACCEPT_OFFER','DECLINE_OFFER'] as const).map(action => {
          const label = action === 'ACCEPT_OFFER' ? 'قبول التغطية' : 'الاعتذار عن التغطية';
          return <button type="button" key={action} disabled={busy} className={action === 'ACCEPT_OFFER' ? rosterPrimary : rosterButton}
            onClick={async () => {
              if (await confirmDialog({title:label, message:o.label+' · '+arabicDate(o.date)+' · '+o.start+' – '+o.end, confirmLabel:label}))
                await update(o.leaveId,{action,offerId:o.id});
            }}>{label}</button>;
        })}</div></> : <p>{o.status === 'ACCEPTED' ? 'وافقت على التغطية · راجع الجدول المنشور لتأكيد تكليفك.' : o.status==='DECLINED'?'اعتذرت عن التغطية':offerLabels[o.status]}</p>}
    </div>)}
  </section>;
}

export function coverageGap(row: LeaveRequest) {
  return (row.affectedShifts ?? []).some(s => (s.remainingCoverage ?? 0) < (s.minimumCoverage ?? 1));
}
export function CoverageImpact({row,busy,update,onPrepareCover}:Props & { row:LeaveRequest;onPrepareCover?:(offer:LeaveOffer)=>void }) {
  const [choices, pick] = useState<Record<string,string>>({});
  const shifts = row.affectedShifts ?? [];
  const gap = coverageGap(row);
  return <div className="grid min-w-0 gap-2 text-sm">
    {shifts.length ? <details open={gap && row.status === 'PENDING'} className={'min-w-0 rounded-lg border px-3 ' + (gap ? 'border-amber-300 bg-amber-50 text-amber-950' : 'border-slate-200')}>
      <summary className="min-h-11 cursor-pointer py-3 font-bold">{gap && 'نقص في التغطية · '}الورديات المتأثرة ({shifts.length})</summary>
      {shifts.map(s => {
        const offer = row.offers?.find(o => o.shiftId === s.id && ['ACCEPTED','PENDING'].includes(o.status));
        const candidate = s.alternatives?.find(c => c.id === choices[s.id]);
        return <div key={s.id} className="grid min-w-0 gap-2 border-t border-slate-200 py-3">
          <strong>{hours(s)}</strong>
          <dl className="grid grid-cols-3 gap-1 text-center">
            {[['قبل الغياب',s.beforeCoverage],['بعد الغياب',s.remainingCoverage],['المطلوب',s.minimumCoverage]].map(([key,value]) =>
              <div key={key} className="rounded-lg bg-white px-1 py-2 text-slate-800"><dt className="text-xs">{key}</dt><dd className="font-bold tabular-nums">{value ?? '—'}</dd></div>)}
          </dl>
          {!offer && row.status === 'PENDING' && (s.alternatives?.length ?
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <select aria-label={'بديل '+s.label} disabled={busy} className={rosterInput+' flex-1 basis-44'} value={candidate?.id ?? ''}
                onChange={e=>pick({...choices,[s.id]:e.target.value})}>
                <option value="">اختر بديلًا متاحًا</option>
                {s.alternatives.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
              </select>
              <button type="button" className={rosterButton} disabled={!candidate || busy} onClick={()=>candidate && void update(row.id,
                {action:'OFFER',shiftId:s.id,userId:candidate.id,impactRevision:row.impactRevision})}><UserRoundPlus size={16} aria-hidden/>طلب تغطية</button>
            </div> : <p>لا يوجد بديل متاح ضمن النطاق.</p>)}
        </div>;
      })}
    </details> : row.status === 'PENDING' && <p>لا تتأثر وردية مجدولة بهذا الطلب.</p>}
    {row.offers?.map(o => <div key={o.id} className="flex flex-wrap items-center justify-between gap-2">
      <span>{o.userName} · {hours(o)} · {offerLabels[o.status]}</span>
      {row.status === 'PENDING' && ['ACCEPTED','PENDING'].includes(o.status) &&
        <button type="button" disabled={busy} className={rosterButton} onClick={async()=>{
          if(await confirmDialog({title:'إلغاء طلب التغطية',message:o.userName+' · '+arabicDate(o.date),confirmLabel:'إلغاء الترشيح'}))
            await update(row.id,{action:'CANCEL_OFFER',offerId:o.id});
        }}>إلغاء الترشيح</button>}
      {row.status === 'APPROVED' && o.status === 'ACCEPTED' && onPrepareCover && row.cancellation?.status !== 'PENDING' &&
        (shifts.some(s => s.id === o.shiftId && s.date === o.date && s.start === o.start && s.end === o.end &&
          s.alternatives?.some(person => person.id === o.userId))
          ? <button type="button" className={rosterButton} disabled={busy} onClick={()=>onPrepareCover(o)}>تجهيز مناوبة البديل</button>
          : <span role="status">تغيّرت الوردية أو لم يعد البديل متاحًا. راجع جدول التغطية.</span>)}
    </div>)}
  </div>;
}
