import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpLeft, X } from 'lucide-react';
import { useEmployeeAvailability } from '../../hooks/useEmployeeAvailability';
import { useModalFocus } from '../../hooks/useModalFocus';
import type { EmployeeAvailabilityRow, EmployeeDetailData, EmployeeDetailRow, EmployeeDetailSection } from '../../shared/employeeAvailability';
import { navigateTo } from '../../services/uiEvents';
import { AvailabilityError, button, clockAt, EmployeeActions, EmployeeName, EmployeeState, field, PageControls, panel, tab, type StaffClock } from './EmployeeAvailabilityParts';

const sections = { work:'الأعمال الجارية', achievements:'الإنجازات', timeline:'سجل النشاط' };

function DetailRow({row,clock}:{row:EmployeeDetailRow; clock:StaffClock}) {
  const { ref } = row;
  const href = ref && '/' + (ref.nav==='news-editor'?'news':ref.nav) + '/' + encodeURIComponent(ref.id);
  return <li className={'rounded-lg p-2.5 [overflow-wrap:anywhere] '+(row.overdue?'bg-red-50':'bg-slate-50')}>
    <p className="flex justify-between gap-2 text-xs text-slate-700">
      <span>{row.source}</span>
      {row.at&&<bdi dir="ltr">{clock.time(row.at)}</bdi>}
    </p>
    {href?<button type="button" className="inline-flex min-h-9 items-center gap-1 text-start text-sm font-bold text-blue-800 hover:underline pointer-coarse:min-h-11"
      onClick={()=>navigateTo.emit(href)}>{row.title}<ArrowUpLeft className="shrink-0" size={15} aria-hidden/></button>:<p className="my-1 text-sm font-semibold">{row.title}</p>}
    <div className="flex flex-wrap gap-x-2 text-xs text-slate-700">
      <span className={row.overdue?'font-semibold text-red-800':row.blocked?'font-semibold text-amber-800':''}>{row.label}</span>
      {row.blocked&&row.overdue&&<strong className="text-red-800">متأخر</strong>}
      {row.dueAt&&<span>الاستحقاق <bdi dir="ltr">{clock.time(row.dueAt)}</bdi></span>}
    </div>
  </li>;
}

interface DetailProps {
  actorId:string;
  listClock:StaffClock;
  person:EmployeeAvailabilityRow;
  inline:boolean;
  close:()=>void;
  denied:()=>void;
  refresh:number;
}

export function EmployeeDetail({actorId,person,inline,close,denied,listClock,refresh}:DetailProps) {
  const [section,select] = useState<EmployeeDetailSection>('work');
  const [page,go] = useState(1);
  const [days,period] = useState('7');
  const params = new URLSearchParams({employee:person.id,section,page:String(page),days});
  const {data,error,reload,forbidden} = useEmployeeAvailability<EmployeeDetailData>(actorId,params.toString(),true,refresh);
  const container = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useModalFocus(!inline,container,{close,initialFocus:()=>closeButton.current});
  useEffect(()=>{
    if(inline)closeButton.current?.focus({preventScroll:true});
  },[inline]);
  useEffect(()=>{
    if(forbidden)denied();
  },[forbidden,denied]);
  useEffect(()=>{if(scroll.current)scroll.current.scrollTop=0;},[section,page,days]);
  if(forbidden)return null;
  const clock = data?clockAt(data.at,data.zone):listClock;
  const content = <aside id="employee-detail" ref={container} role={inline?'complementary':'dialog'}
    aria-modal={!inline||undefined} dir="rtl" aria-label={'تفاصيل '+person.name}
    onKeyDown={e=>{if(inline&&e.key==='Escape'&&!e.defaultPrevented){e.stopPropagation();e.preventDefault();close();}}}
    className={panel+' flex flex-col text-slate-900 '+(inline?'sticky top-2 max-h-[calc(100dvh-8rem)]':'max-h-[90dvh] w-full max-w-md rounded-b-none pb-[env(safe-area-inset-bottom)] sm:rounded-b-xl')}>
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 p-3">
      <EmployeeName person={person}/>
      <button ref={closeButton} type="button" aria-label="إغلاق التفاصيل" className={button+' shrink-0'} onClick={close}>
        <X size={18} aria-hidden/>
      </button>
    </div>
    <div className="min-h-0 space-y-3 p-3 pb-0">
      <div className="grid grid-cols-2 gap-2 text-xs">
        <EmployeeState person={data?.employee??person} clock={clock} details/>
      </div>
      <div data-madar-tabs role="group" aria-label="تفاصيل العمل" className="flex gap-1">
        {(Object.keys(sections) as EmployeeDetailSection[]).map(id=><button type="button" key={id} className={tab+' grow text-balance'}
          aria-pressed={section===id} onClick={e=>{e.currentTarget.focus({preventScroll:true});select(id);go(1);}}>{sections[id]}</button>)}
      </div>
      {section!=='work'&&<select className={field} aria-label="فترة التفاصيل" value={days}
        onChange={event=>{event.currentTarget.focus({preventScroll:true});period(event.target.value);go(1);}}>
        <option value="1">اليوم</option>
        <option value="7">آخر ٧ أيام</option>
        <option value="30">آخر ٣٠ يومًا</option>
      </select>}
    </div>
    <div ref={scroll} className="min-h-0 space-y-2 overflow-y-auto overscroll-contain p-3 text-sm">
      {error&&<AvailabilityError text={error} stale={!!data} retry={reload}/>}
      {!data&&!error&&<p role="status">جارٍ تحميل التفاصيل…</p>}
      {data?.partial&&<p role="alert" className="text-amber-800">بعض السجلات غير متاحة. قد تكون القائمة غير مكتملة.</p>}
      {data&&(!data.available?<p role="status">تفاصيل هذا القسم غير متاحة ضمن نطاق العرض.</p>:
        !data.total?<p role="status">لا توجد سجلات مطابقة ضمن نطاق العرض.</p>:<>
          <p className="text-xs text-slate-600">{sections[section]} · {data.total} · <bdi>{data.zone}</bdi></p>
          <ul className="space-y-2">{data.rows.map(row=><DetailRow row={row} clock={clock} key={row.id}/>)}</ul>
          <PageControls data={data} go={go}/>
        </>)}
    </div>
    {data&&!error&&(data.employee.canAssign||data.employee.canMessage)&&<div className="shrink-0 border-t border-slate-200 p-3">
      <EmployeeActions actorId={actorId} person={data.employee}/>
    </div>}
  </aside>;
  return inline?content:createPortal(<div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/45 sm:items-center sm:p-4"
    onClick={event=>{if(event.target===event.currentTarget)close();}}>{content}</div>,document.body);
}
