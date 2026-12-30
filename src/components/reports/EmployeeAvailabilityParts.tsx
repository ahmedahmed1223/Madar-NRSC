import { ChevronLeft, ChevronRight, ClipboardPlus, MessageSquare } from 'lucide-react';
import { dmChannel } from '../../shared/chat';
import { dutyLabels, sessionLabels, type EmployeeAvailabilityRow } from '../../shared/employeeAvailability';
import { navigateTo } from '../../services/uiEvents';
import { stationWall } from '../../shared/stationTime';

export const button = 'inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 md:min-h-9 md:min-w-9 pointer-coarse:min-h-11 pointer-coarse:min-w-11';
export const field = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm font-medium text-slate-900 md:min-h-10 pointer-coarse:min-h-11';
export const tab = 'inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 aria-pressed:bg-blue-50 aria-pressed:text-blue-800 sm:text-sm';
export const panel = 'min-w-0 rounded-xl border border-slate-200 bg-white';

export function clockAt(at: string, zone: string) {
  const today = stationWall(Date.parse(at), zone).date;
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone:zone,hour:'2-digit',minute:'2-digit' });
  const date = new Intl.DateTimeFormat('en-GB', { timeZone:zone,day:'2-digit',month:'2-digit' });
  function time(value:string|number, day=today) {
    if(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.split('-').reverse().join('/');
    const ms = typeof value === 'number' ? value : Date.parse(value);
    if (!Number.isFinite(ms)) return 'غير متاح';
    const local = stationWall(ms, zone).date;
    return (local === day ? '' : date.format(ms) + (local.slice(0,4) !== today.slice(0,4) ? '/' + local.slice(0,4) : '') + ' ') + clock.format(ms);
  }
  function interval(span: {start:number; end:number}) {
    return <bdi className="tabular-nums" dir="ltr">{time(span.start)} – {time(span.end,stationWall(span.start,zone).date)}</bdi>;
  }
  return { today, time, interval };
}
export type StaffClock = ReturnType<typeof clockAt>;

export function EmployeeName({person}:{person:EmployeeAvailabilityRow}) {
  const initials = person.name.trim().split(/\s+/).slice(0,2).map(word=>Array.from(word)[0]).join(' ');
  return <div className="flex min-w-0 items-center gap-2">
    <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-blue-50 text-xs font-semibold text-blue-800">{initials}</span>
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <h3 className="text-sm font-bold">{person.name}</h3>
      <p className="text-xs text-slate-600">{[person.stationPath,person.departmentPath,person.specialty].filter(Boolean).join(' · ')}</p>
    </div>
  </div>;
}

export function EmployeeState({person,clock,details=false}:{person:EmployeeAvailabilityRow;clock:StaffClock;details?:boolean}) {
  return <>
    <div className="grid min-w-0 items-center gap-0.5">
      <strong className={'flex items-center gap-1.5 '+(person.session==='recent'?'text-emerald-800':'text-slate-800')}>
        <span aria-hidden className={'size-2 shrink-0 rounded-full '+(person.session==='recent'?'bg-emerald-700':person.session==='idle'?'bg-amber-600':'border border-slate-600')}/>
        {sessionLabels[person.session]}
      </strong>
      <span className="text-slate-600">{person.lastSeen?<>آخر نشاط <bdi dir="ltr">{clock.time(person.lastSeen)}</bdi></>:'آخر نشاط غير متاح'}</span>
    </div>
    <div className="grid min-w-0 gap-0.5">
      <strong>{dutyLabels[person.duty]}</strong>
      {person.current&&clock.interval(person.current)}
      {person.onLeave&&<strong className="text-amber-800">إجازة معتمدة</strong>}
      {person.onLeave===null&&<span className="text-slate-600">الإجازات غير متاحة</span>}
      {person.next&&<span className="text-slate-600">التالية {clock.interval(person.next)}</span>}
      {person.next?.leaveOverlap&&<strong className="text-amber-800">تعارض مع إجازة</strong>}
      {details&&!person.next&&<span className="text-slate-600">لا توجد مناوبة تالية مؤكدة خلال ٢٤ ساعة</span>}
    </div>
  </>;
}

type Contact = Pick<EmployeeAvailabilityRow,'id'|'name'|'canAssign'|'canMessage'>;
export function EmployeeActions({actorId,person,compact=false}:{actorId:string;person:Contact;compact?:boolean}) {
  if (!person.canMessage&&!person.canAssign) return null;
  return <div className={'relative flex items-center '+(compact?'gap-1':'gap-2')}>
    {person.canMessage&&<button type="button" className={button+(compact?'':' flex-1')} title="مراسلة"
      aria-label={'مراسلة '+person.name} onClick={()=>navigateTo.emit('/messages/'+encodeURIComponent(dmChannel(actorId,person.id)))}>
      <MessageSquare size={16} aria-hidden/>{!compact&&'مراسلة'}
    </button>}
    {person.canAssign&&<button type="button" className={compact?button:'inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-2 text-sm font-bold text-white hover:bg-blue-800'}
      title="إسناد مهمة" aria-label={'إسناد مهمة إلى '+person.name} onClick={()=>navigateTo.emit('/tasks/'+encodeURIComponent('assign-person:'+person.id))}>
      <ClipboardPlus size={16} aria-hidden/>{!compact&&'إسناد مهمة'}
    </button>}
  </div>;
}

export function PageControls({data,go}:{data:{page:number;pages:number};go:(page:number)=>void}) {
  if(data.pages<2)return null;
  return <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
    <button type="button" className={button} disabled={data.page<=1} onClick={()=>go(data.page-1)}>
      <ChevronRight size={15} aria-hidden/>السابق
    </button>
    <span>{data.page} من {data.pages}</span>
    <button type="button" className={button} disabled={data.page>=data.pages} onClick={()=>go(data.page+1)}>
      التالي<ChevronLeft size={15} aria-hidden/>
    </button>
  </div>;
}

export function AvailabilityError({text,stale,retry}:{text:string;stale:boolean;retry:()=>void}) {
  return <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
    <span>{text} {stale?'البيانات المعروضة قديمة.':'بيانات التوفّر غير متاحة.'}</span>
    <button type="button" onClick={retry} className={button}>إعادة المحاولة</button>
  </div>;
}
