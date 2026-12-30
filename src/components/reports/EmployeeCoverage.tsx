import { useState } from 'react';
import { CalendarDays, ChevronDown } from 'lucide-react';
import { useEmployeeAvailability } from '../../hooks/useEmployeeAvailability';
import { GregorianDateField } from '../common/GregorianDateReadback';
import { sessionLabels, type EmployeeCoverageData, type EmployeeCoverageRow } from '../../shared/employeeAvailability';
import { AvailabilityError, clockAt, EmployeeActions, field, panel } from './EmployeeAvailabilityParts';

interface Props {
  actorId:string;
  station:string;
  department:string;
  specialty:string;
  enabled:boolean;
  refresh:number;
}

const noSuggestions:Record<NonNullable<EmployeeCoverageRow['candidateReason']>,string>={
  ended:'انتهت هذه المناوبة. تتاح اقتراحات البدلاء للمناوبات الحالية والقادمة.',
  restricted:'لا تتيح صلاحياتك الحالية مراسلة بديل أو إسناد العمل إليه ضمن هذا النطاق.',
  workload:'تعذّر التحقق من أعباء العمل لاقتراح بديل. يبقى عدد المتاحين محسوبًا من الجدول.',
  none:'لا توجد اقتراحات ضمن نطاقك لهذه المناوبة.',
};

export function EmployeeCoverage({actorId,station,department,specialty,enabled,refresh}:Props) {
  const [date,pick] = useState('');
  const params = new URLSearchParams({coverage:'1',station,department});
  if(date)params.set('date',date);
  if(specialty)params.set('specialty',specialty);
  const ready = !!station && !!department;
  const {data,reading,error,reload} = useEmployeeAvailability<EmployeeCoverageData>(actorId,params.toString(),ready&&enabled,refresh);
  const clock = data && clockAt(data.at,data.zone);

  return <section aria-label="تغطية المناوبات" className={panel+' divide-y divide-slate-200'}>
    <header className="flex flex-wrap items-center justify-between gap-2 p-3">
      <div>
        <h3 className="font-bold">تغطية المناوبات</h3>
        {data&&clock&&<p className="text-xs text-slate-600">آخر تحديث <bdi dir="ltr">{clock.time(data.at)} · {data.zone}</bdi></p>}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <label className="min-w-0 text-xs font-semibold">
          <span className="sr-only">تاريخ التغطية</span>
          <GregorianDateField aria-label="تاريخ التغطية" className={field} value={date||data?.date||''} onChange={e=>pick(e.target.value)}/>
        </label>
        <button type="button" className="min-h-11 px-2 text-sm font-semibold text-blue-800 hover:underline" onClick={()=>pick('')}>اليوم</button>
      </div>
    </header>
    {!ready?<p role="status" className="flex items-center gap-2 p-4 text-sm">
      <CalendarDays className="shrink-0 text-blue-700" size={20} aria-hidden/>اختر المحطة والقسم لعرض التغطية حسب الجدول المنشور.</p>:
      <div className="space-y-2 p-3 text-sm">
        <p className="text-slate-700">تُحسب التغطية من الجدول بعد استبعاد الإجازات المعتمدة، بصرف النظر عن حالة الاتصال.</p>
        {reading&&!data&&<p role="status">جارٍ تحميل التغطية…</p>}
        {error&&<AvailabilityError text={error} stale={!!data} retry={reload}/>}
        {data?.partial&&<p role="alert" className="text-amber-800">سجلات التغطية غير مكتملة. تحقّق من الجدول.</p>}
        {data&&!data.rows.length&&<p role="status">لا يوجد جدول متاح لهذه الفترة ضمن النطاق المختار.</p>}
      </div>}
    {data&&clock&&<div className="grid grid-cols-1 gap-2 p-3 @lg/staff:grid-cols-2 @4xl/staff:grid-cols-3">
      {data.rows.map(row=>{
        const unknown=data.partial||row.shortage==null||row.minimum==null||row.available==null||row.planned==null;
        const tone=unknown?'border-dashed border-slate-300 bg-slate-50':row.shortage?'border-red-200 bg-red-50 text-red-900':'border-blue-200 bg-blue-50 text-blue-900';
        return <details key={row.id} className={'group self-start rounded-lg border '+tone}>
          <summary className="grid min-h-11 cursor-pointer list-none gap-2 p-3 text-sm">
            <span className="flex flex-wrap items-center justify-between gap-1 font-semibold">
              {row.label} {clock.interval(row)}
              <ChevronDown size={17} className="group-open:rotate-180" aria-hidden/>
            </span>
            <strong>{unknown?'غير محسوم':row.shortage?'نقص في التغطية · '+row.shortage:'التغطية مكتملة'}</strong>
            <span className="text-xs">الحد الأدنى {row.minimum??'غير محدد'} · في الجدول {row.planned??'غير متاح'} · المتاحون {row.available??'غير متاح'}</span>
          </summary>
          <div className="space-y-1 rounded-b-lg bg-white p-3 text-xs text-slate-900">
            {unknown?<p>راجع اكتمال الجدول والحد الأدنى للقسم.</p>:
              !row.shortage?<p>لا يوجد نقص حسب الجدول المنشور.</p>:
                error?<p>حدّث التغطية قبل التواصل مع البدلاء.</p>:
                !row.candidates.length?<p>{noSuggestions[row.candidateReason??'none']}</p>:<>
                  <strong className="text-sm">بدلاء محتملون للتواصل</strong>
                  <p className="text-slate-700">تحقق من التفرغ قبل الإسناد. لا يغيّر التواصل جدول الدوام.</p>
                  {row.candidates.map(person=><div key={person.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 py-2">
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <strong>{person.name}</strong> · {person.specialty}
                      <p>{sessionLabels[person.session]} · أعمال جارية {person.open??'غير متاحة'}</p>
                    </div>
                    <EmployeeActions actorId={actorId} person={person} compact/>
                  </div>)}
                </>}
          </div>
        </details>;
      })}
    </div>}
  </section>;
}
