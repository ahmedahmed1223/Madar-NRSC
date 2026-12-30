import { useEffect, useRef, useState } from 'react';
import { Activity, AlarmClock, CalendarDays, ChevronLeft, Clock3, RefreshCw, RotateCcw, Search, SlidersHorizontal, Users } from 'lucide-react';
import type { User } from '../../types';
import { dutyLabels, sessionLabels, type EmployeeAvailabilityData } from '../../shared/employeeAvailability';
import { useEmployeeAvailability } from '../../hooks/useEmployeeAvailability';
import { AvailabilityError, button, clockAt, EmployeeActions, EmployeeName, EmployeeState, field, PageControls, panel, tab } from './EmployeeAvailabilityParts';
import { EmployeeDetail } from './EmployeeDetail';
import { EmployeeCoverage } from './EmployeeCoverage';

const initial={station:'',department:'',specialty:'',session:'',duty:'',work:'',location:''};
const duties={...dutyLabels,leave:'إجازة معتمدة',upcoming:'مناوبة خلال ٢٤ ساعة',overlap:'تعارض مع إجازة',backup:'بدلاء محتملون'};
const workload={open:'أعمال جارية',overdue:'أعمال متأخرة',blocked:'أعمال متعطلة',clear:'دون أعمال جارية',unknown:'عبء غير معروف'};
const locations={station:'محطة',field:'نقطة ميدانية'};
const asOptions=(values:Record<string,string>)=>Object.entries(values).map(([id,name])=>({id,name}));
const counters=[
  {id:'team', label:'الفريق', Icon:Users},
  {id:'current', label:'في المناوبة', Icon:Clock3},
  {id:'recent', label:'نشطون الآن', Icon:Activity},
  {id:'overdue', label:'لديهم تأخير', Icon:AlarmClock},
] as const;
const rowGrid='@xl/list:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)_minmax(0,1.12fr)_minmax(0,1fr)_6.5rem]';

export default function EmployeeAvailability({actor}:{actor:User}) {
  const [typing,type]=useState('');
  const [search,setSearch]=useState('');
  const [filters,set]=useState(initial);
  const [expanded,toggle]=useState(false);
  const [coverage,showCoverage]=useState(false);
  const [quick,selectQuick]=useState('team');
  const [sort,order]=useState('name');
  const [page,go]=useState(1);
  const [selected,select]=useState('');
  const [inline,split]=useState(false);
  const [revision,refresh]=useState(0);
  const opener=useRef<HTMLButtonElement>(null);
  const root=useRef<HTMLElement>(null);
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    const measure=()=>split((root.current?.clientWidth??0)>=1024&&window.innerHeight>=600);
    const resize=new ResizeObserver(measure);
    resize.observe(root.current!);
    window.addEventListener('resize',measure);
    return ()=>{resize.disconnect();window.removeEventListener('resize',measure);};
  },[]);
  useEffect(()=>{
    if(typing.trim()===search)return;
    const wait=window.setTimeout(()=>{setSearch(typing.trim());go(1);select('');},350);
    return ()=>clearTimeout(wait);
  },[typing,search]);

  const {station,department,specialty}=filters;
  const params=new URLSearchParams({page:String(coverage?1:page)});
  const criteria=coverage?{station,department,specialty}:{...filters,search,sort,quick:quick==='team'?'':quick};
  for(const [key,value] of Object.entries(criteria))if(value)params.set(key,value);
  const {data,error,reading,reload,invalidate}=useEmployeeAvailability<EmployeeAvailabilityData>(actor.id,params.toString());
  const clock=data&&clockAt(data.at,data.zone);
  const person=!coverage&&!error&&data?.rows.find(row=>row.id===selected);
  useEffect(()=>{
    if(selected&&!person)select('');
  },[selected,person]);
  const close=()=>{
    select('');
    opener.current?.focus({preventScroll:true});
  };
  const reset=()=>{
    set(initial);type('');setSearch('');go(1);select('');selectQuick('team');order('name');
  };
  const update=(key:keyof typeof filters,value:string)=>{
    go(1);select('');selectQuick('team');
    set(old=>({...old,...(key==='station'||key==='location'?{department:''}:{}),...(key==='location'?{station:''}:{}),
      ...(coverage&&key==='station'?{location:''}:{}),
      ...(['station','department','location'].includes(key)?{specialty:''}:{}),[key]:value}));
  };
  const pick=(key:keyof typeof filters,label:string,all:string,options:{id:string;name:string;path?:string}[]=[])=>
    <select value={filters[key]} title={options.find(item=>item.id===filters[key])?.path??labels[key]??all} aria-label={label} onChange={e=>update(key,e.target.value)} className={field}>
      <option value="">{all}</option>
      {options.map(o=><option key={o.id} value={o.id}>{o.path||o.name}</option>)}
    </select>;
  const labels:Record<keyof typeof filters,string|undefined>={
    station:data?.stations.find(s=>s.id===station)?.name,
    department:data?.departments.find(d=>d.id===department)?.name,
    specialty,
    session:sessionLabels[filters.session as keyof typeof sessionLabels],
    duty:duties[filters.duty as keyof typeof duties],
    work:workload[filters.work as keyof typeof workload],
    location:locations[filters.location as keyof typeof locations],
  };
  const active=(Object.keys(labels) as (keyof typeof filters)[]).filter(k=>filters[k]&&(!coverage||['station','department','specialty'].includes(k)));
  const visibleScope=coverage||expanded;
  const openFilters=<button type="button" className={button} aria-expanded={expanded} aria-controls="staff-scope" onClick={()=>toggle(v=>!v)}>
    <SlidersHorizontal size={16} aria-hidden/>الفلاتر{active.length>0&&<span>({active.length})</span>}
  </button>;
  return <section className="@container/staff min-w-0 space-y-3 text-slate-900" dir="rtl" aria-label="توفر الموظفين" ref={root}>
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-bold sm:text-xl">متابعة الموظفين</h2>
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
        {data&&clock&&<p>آخر تحديث <bdi dir="ltr">{clock.time(data.at)} · {data.zone}</bdi></p>}
        <button type="button" className={button} aria-label="تحديث" title="تحديث" disabled={reading} onClick={()=>{refresh(n=>n+1);reload();}}>
          <RefreshCw aria-hidden size={16} className={reading?'motion-safe:animate-spin':''}/>
        </button>
      </div>
    </header>
    <div data-madar-tabs role="group" aria-label="منظور المتابعة" className="flex gap-1.5 border-b border-slate-200 pb-1">
      <button type="button" className={tab} aria-pressed={!coverage} onClick={()=>showCoverage(false)}>
        <Users size={17} aria-hidden/>الفريق الآن
      </button>
      <button type="button" className={tab} aria-pressed={coverage} onClick={()=>{select('');showCoverage(true);}}>
        <CalendarDays size={17} aria-hidden/>تغطية المناوبات
      </button>
    </div>
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {!coverage&&<div className="flex w-full min-w-0 items-center gap-2 @4xl/staff:flex-1">
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">اسم الموظف</span>
          <Search size={17} aria-hidden className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-slate-500"/>
          <input type="search" value={typing} maxLength={180} className={field+' ps-9 placeholder:text-slate-600'} placeholder="ابحث باسم الموظف أو التخصص" onChange={e=>type(e.target.value)}/>
        </label>
        {openFilters}
      </div>}
      <div className={(visibleScope?'grid':'hidden @4xl/staff:grid')+' min-w-0 basis-full grid-cols-1 gap-2 @md/staff:grid-cols-3 @4xl/staff:w-[48%] @4xl/staff:basis-auto'}>
        {pick('station','المحطة','كل المحطات',data?.stations.filter(s=>coverage||!filters.location||s.kind===filters.location))}
        {pick('department','القسم','كل الأقسام',data?.departments)}
        {coverage?pick('specialty','تخصص البدلاء','كل تخصصات البدلاء',data?.specialties.map(name=>({id:name,name}))):
          pick('session','الاتصال','كل حالات الاتصال',asOptions(sessionLabels))}
      </div>
      <button type="button" className={button+' ms-auto '+(visibleScope?'':'@max-4xl/staff:hidden!')} onClick={reset}>
        <RotateCcw size={15} aria-hidden/>مسح الفلاتر
      </button>
    </div>
    <div id="staff-scope" hidden={!expanded||coverage}>
      <div className="grid min-w-0 grid-cols-1 items-end gap-2 @sm/staff:grid-cols-2 @2xl/staff:grid-cols-4">
        {pick('location','نوع الموقع','كل المواقع',asOptions(locations))}
        {pick('specialty','التخصص','كل التخصصات',data?.specialties.map(name=>({id:name,name})))}
        {pick('duty','الدوام','كل حالات الدوام',asOptions(duties))}
        {pick('work','الأعمال','كل حالات العمل',asOptions(workload))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-700">
        <button type="button" aria-pressed={filters.duty==='backup'} className={button+' aria-pressed:bg-blue-50 aria-pressed:text-blue-800'}
          onClick={()=>update('duty',filters.duty==='backup'?'':'backup')}>بدلاء محتملون</button>
        {data&&<span>مناوبة خلال ٢٤ ساعة {data.counts.upcoming} · إجازة معتمدة {data.counts.onLeave} · تعارض مع إجازة {data.counts.overlap}</span>}
      </div>
    </div>
    {!visibleScope&&data&&active.length>0&&<div className="flex flex-wrap items-center gap-1 text-xs">
      {active.map(key=>labels[key]&&<button type="button" key={key} className={button+' break-words'} aria-label={'إلغاء فلتر '+labels[key]}
        onClick={()=>update(key,'')}><span>{labels[key]}</span><RotateCcw size={13} aria-hidden/></button>)}
    </div>}
    {data?.delegated&&<p className="text-xs text-slate-600">نطاق العرض حسب تفويض الدوام في الإشراف الوظيفي.</p>}
    {error&&<AvailabilityError text={error} stale={!!data} retry={reload}/>}
    {reading&&!data&&<p role="status" className="p-3 text-sm text-slate-600">جارٍ تحديث الدوام والاتصال…</p>}
    {data?.partial&&<p role="alert" className="text-sm text-amber-800">بعض السجلات غير متاحة. لا تعتمد على الأعداد في تحديد التغطية.</p>}
    {coverage?<EmployeeCoverage actorId={actor.id} station={station} department={department} specialty={specialty}
      enabled={!!data&&!error} refresh={revision}/>:
      <>
        <div role="group" aria-label="تصفية الفريق" className={panel+' grid grid-cols-2 overflow-hidden @xl/staff:grid-cols-4'}>
          {counters.map(({id,label,Icon})=>{
            const unknown=id==='overdue'&&data&&!data.workload;
            return <button type="button" key={id} aria-pressed={quick===id} disabled={unknown&&quick!==id}
              className="flex min-h-11 min-w-0 items-center gap-1.5 border-b-[3px] border-b-transparent px-2 py-1 text-start text-xs text-slate-700 hover:bg-slate-50 focus-visible:-outline-offset-4 aria-pressed:border-b-blue-700 aria-pressed:bg-blue-50 aria-pressed:text-blue-800 sm:min-h-13 sm:px-3 sm:text-sm"
              onClick={()=>{select('');go(1);selectQuick(id===quick?'team':id);}}>
              <Icon size={17} className={id==='overdue'?'shrink-0 text-red-700':'shrink-0'} aria-hidden/>
              <span>{label}</span>
              <strong className="ms-auto tabular-nums">{unknown?'غير متاح':data?.counts[id]??'…'}</strong>
            </button>;
          })}
        </div>
        {data&&clock&&<>
          {filters.duty==='backup'&&<p className="text-sm">المناوبون النشطون دون إجازة. تحقّق من التفرغ قبل الإسناد.</p>}
          <div className={'grid min-w-0 items-start gap-3 '+(inline&&person?'grid-cols-[minmax(0,1fr)_minmax(21rem,29%)]':'grid-cols-1')}>
            <div className={panel+' @container/list overflow-hidden'}>
              <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-1.5">
                <h3 className="font-bold" ref={heading} tabIndex={-1}>
                  الموظفون <span className="text-xs font-medium text-slate-600" aria-live="polite">{data.total} من {data.counts.team}</span>
                </h3>
                <select className="min-h-11 max-w-full rounded-lg bg-transparent p-1 text-xs font-semibold text-slate-700" aria-label="ترتيب القائمة"
                  value={sort} onChange={event=>{order(event.target.value);select('');go(1);}}>
                  <option value="name">ترتيب بالاسم</option>
                  <option value="recent">الأحدث نشاطًا</option>
                  {data.workload&&<><option value="load">الأكثر أعمالًا</option><option value="late">الأكثر تأخيرًا</option></>}
                </select>
              </header>
              {!data.total?<div className="space-y-2 p-5 text-sm text-slate-700">
                <p role="status">لا يوجد موظفون ضمن النطاق والفلاتر الحالية.</p>
                {(search||active.length>0||quick!=='team')&&<button type="button" className={button} onClick={reset}>عرض الفريق كله</button>}
              </div>:<>
                <div className={'hidden gap-2 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 @xl/list:grid '+rowGrid} aria-hidden>
                  <span>الموظف والمحطة</span><span>الاتصال</span><span>الدوام</span><span>الأعمال</span><span>الإجراءات</span>
                </div>
                {data.rows.map(row=>{
                  const open=selected===row.id;
                  return <article key={row.id}
                    className={'relative grid min-w-0 grid-cols-2 items-center gap-2 border-t border-slate-200 p-3 text-xs '+rowGrid+' '+(open?'bg-blue-50':'hover:bg-slate-50')}>
                    <div className="col-span-2 min-w-0 pe-5 @xl/list:col-span-1 @xl/list:pe-0"><EmployeeName person={row}/></div>
                    <EmployeeState person={row} clock={clock}/>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 @xl/list:grid">
                      <span>{row.open==null?'الأعمال غير متاحة':row.open===0?'لا أعمال جارية':'جارية · '+row.open}</span>
                      {!!row.overdue&&<strong className="text-red-800">متأخرة · {row.overdue}</strong>}
                      {!!row.blocked&&<strong className="text-amber-800">متعطلة · {row.blocked}</strong>}
                    </div>
                    <button type="button" className="absolute inset-0 flex w-full justify-end rounded-sm px-1 pt-5 text-slate-600 focus-visible:-outline-offset-2 @xl/list:items-center @xl/list:pt-0"
                      aria-label={'تفاصيل '+row.name} aria-expanded={open} aria-controls={open?'employee-detail':undefined}
                      onClick={e=>{opener.current=e.currentTarget;select(open?'':row.id);}}>
                      <ChevronLeft size={17} aria-hidden/>
                    </button>
                    <div className="flex justify-end @xl/list:justify-start">
                      {!error&&!open&&<EmployeeActions actorId={actor.id} person={row} compact/>}
                    </div>
                  </article>;
                })}
                {data.pages>1&&<div className="border-t border-slate-200 p-2">
                  <PageControls data={data} go={p=>{select('');go(p);heading.current?.scrollIntoView({block:'start'});}}/>
                </div>}
              </>}
            </div>
            {person&&<EmployeeDetail key={person.id} actorId={actor.id} person={person} inline={inline} listClock={clock}
              close={close} denied={()=>{select('');invalidate();}} refresh={revision}/>}
          </div>
          <footer className="space-y-1 text-xs text-slate-600">
            <p>نشط الآن يعني استخدام الحساب خلال ٥ دقائق، ولا يثبت الحضور أو الإنتاجية.</p>
            <p>الأعمال الجارية حسب المصادر المسموح بها. التحديث كل دقيقة أثناء العرض.</p>
          </footer>
        </>}
      </>}
  </section>;
}
