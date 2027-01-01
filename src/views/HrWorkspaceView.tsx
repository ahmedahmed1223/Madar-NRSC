import { useEffect, useState } from 'react';
import { RefreshCw, CalendarDays } from 'lucide-react';
import type { User } from '../types';
import type { HrScope } from '../shared/hrLeavePolicy';
import { downloadReportFile } from '../services/http';
import { apiService } from '../services/api';
import { dataStore } from '../services/dataStore';
import { useLiveData } from '../hooks/useLiveData';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { useSettingsFormGuard } from '../hooks/useSettingsFormGuard';
import { confirmUnsavedDiscard, useUnsavedChangesGuard } from '../hooks/useUnsavedChangesGuard';
import { RbacService } from '../services/rbacService';
import { navigateTo } from '../services/uiEvents';
import { addDaysIso, arabicDate, stationTimeZone } from '../shared/dates';
import { stationWall } from '../shared/stationTime';
import { GregorianDateField } from '../components/common/GregorianDateReadback';
import { FilterTabs } from '../components/common/FilterTabs';
import { ChangingCount } from '../components/common/ChangingCount';
import { HrRequestsPanel } from '../components/hr/HrRequestsPanel';
import { HrPeoplePanel } from '../components/hr/HrPeoplePanel';
import { HrPolicyPanel, HrBalancePanel } from '../components/hr/HrConfigurationPanel';
import { fmtHr, hrButton, hrField, hrLabel, hrPanel, hrScopeQuery, HrState, useHrRead, type HrOptions, type HrReport } from '../components/hr/hrUi';

type Tab='requests'|'people'|'coverage'|'policy'|'balances';
const tabs:{id:Tab;label:string}[]=[{id:'requests',label:'الطلبات'},{id:'people',label:'الموظفون'},{id:'coverage',label:'الدوام والتغطية'},{id:'policy',label:'السياسات'},{id:'balances',label:'الأرصدة'}];

function HrCoveragePanel({scope,range,stamp,canExport}: {scope:HrScope;range:{from:string;to:string};stamp:string;canExport:boolean}) {
  const read=useHrRead<HrReport>('/api/v1/hr/report?'+hrScopeQuery(scope,range),stamp);
  const [exporting,setExporting]=useState(false),[exportError,setExportError]=useState('');
  async function download(){setExporting(true);setExportError('');try{await downloadReportFile('/api/v1/hr/report/export',{...scope,...range},'hr-report.csv');}catch(error){setExportError(error instanceof Error?error.message:'تعذّر التصدير.');}finally{setExporting(false);}}
  if(!read.data)return <HrState {...read}>{null}</HrState>;
  const report=read.data;
  return <HrState {...read}><section className={hrPanel+' grid gap-2 min-w-0'} aria-label="الدوام والتغطية">
    <header>
      <h2 className="text-base font-bold text-slate-900">التغطية المنشورة والإجازات</h2>
      <p className="text-xs text-slate-600">التوقيت · <bdi>{report.zone}</bdi> · آخر قراءة <time dateTime={report.asOf}>{new Date(report.asOf).toLocaleString('ar',{timeZone:report.zone})}</time></p>
      <p className="mt-1 flex items-center gap-1 text-xs font-semibold text-slate-700"><CalendarDays size={15} aria-hidden/>الجدول المخطط لا يثبت الحضور الفعلي.</p>
    </header>
    {report.partial&&<p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">بعض بيانات التغطية غير متاحة. القيم المجهولة لم تحوّل إلى صفر.</p>}
    <div role="region" aria-label="جدول التغطية المنشورة" className="max-h-[32rem] overflow-auto rounded-lg border border-slate-200" tabIndex={0}><table className="min-w-[32rem] w-full text-start text-sm"><thead className="sticky top-0 bg-slate-100"><tr><th scope="col" className="p-2 text-start">اليوم والوردية</th><th scope="col" className="p-2 text-start">مخطط</th><th scope="col" className="p-2 text-start">متاح</th><th scope="col" className="p-2 text-start">الحد الأدنى</th><th scope="col" className="p-2 text-start">الحالة</th></tr></thead>
      <tbody className="divide-y divide-slate-200">{report.coverage.map(row=><tr key={row.date+':'+row.shiftId}><th scope="row" className="p-2 text-start font-semibold">{arabicDate(row.date)}<p className="text-xs font-normal text-slate-600">{row.label} · <bdi dir="ltr">{row.start}–{row.end}</bdi></p>{row.skills?.map(skill=><p key={skill.skill} className="text-xs font-normal text-slate-600">{skill.skill}: {fmtHr(skill.confirmed)} / {fmtHr(skill.minimum)} · {skill.status==='met'?'مستوفى':skill.status==='gap'?'فجوة مؤكدة':'غير معلوم'}</p>)}</th><td className="p-2 tabular-nums">{fmtHr(row.planned)}</td><td className="p-2 tabular-nums">{fmtHr(row.available)}</td><td className="p-2">{row.minimum==null?'غير محدد':fmtHr(row.minimum)}</td><td className="p-2">{row.available==null?<span className="text-slate-600">غير معلوم</span>:row.minimum==null?<span className="text-slate-600">دون حد أدنى</span>:row.available<row.minimum?<span className="inline-flex rounded-md bg-amber-50 px-2 py-1 font-semibold text-amber-900">فترة مفتوحة: {fmtHr(row.gap)} مطلوب</span>:<span className="inline-flex rounded-md bg-emerald-50 px-2 py-1 font-semibold text-emerald-900">مستوفى</span>}</td></tr>)}</tbody></table></div>
    <p className="text-xs text-slate-600 sm:hidden">مرّر الجدول أفقيًا للاطلاع على جميع الأعمدة.</p>
    <h3 className="font-semibold text-slate-900">ملخص المناوبات والإجازات</h3>
    {report.staffing.unknownPeriods>0&&<p className="text-sm text-slate-600">فترات غير معلومة: <bdi className="font-semibold tabular-nums">{report.staffing.unknownPeriods}</bdi> · المجاميع تخص الفترات المعروفة فقط.</p>}
    <dl className="grid grid-cols-2 gap-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-50 sm:grid-cols-4">
      {[['موظفون ضمن النطاق',report.members],['مناوبات مخططة مسجلة',report.plannedShifts],['ساعات مخططة مسجلة',report.plannedHours],['مناوبات متأثرة بإجازة',report.affectedShifts]].map(([label,value])=><div key={String(label)} className="min-w-0 border-e border-b border-slate-200 p-3"><dt className="text-sm text-slate-600">{label}</dt><dd className="mt-1 text-lg font-bold tabular-nums"><ChangingCount value={fmtHr(value as number|null)}/></dd></div>)}
    </dl>
    <dl className="flex flex-wrap gap-x-5 gap-y-2 border-y border-slate-200 py-2 text-sm">
      {([['قيد المراجعة',report.leaves.pending],['معتمدة',report.leaves.approved],['مرفوضة',report.leaves.rejected],['مسحوبة',report.leaves.withdrawn],['ملغاة',report.leaves.cancelled],['إلغاء قيد المراجعة',report.leaves.cancellationPending]] as const).map(([label,value])=><div key={label} className="flex gap-2"><dt className="text-slate-600">{label}</dt><dd className="font-semibold tabular-nums">{fmtHr(value)}</dd></div>)}
    </dl>
    <details className="rounded-lg border border-slate-200 p-3"><summary className="cursor-pointer font-semibold">توزيع المناوبات المخططة والتغطية</summary><p className="text-xs text-slate-600 py-2">فترات مفتوحة {report.staffing.openPeriods} · غير معلومة {report.staffing.unknownPeriods} · عروض تغطية معلقة {report.staffing.reserveOffers.pending} · مقبولة {report.staffing.reserveOffers.accepted} (ليست تعيينات منشورة). لا ترتيب تلقائي للموظفين ولا قياس حضور.</p><div role="region" aria-label="توزيع المناوبات" className="overflow-x-auto max-h-80" tabIndex={0}><table className="min-w-[32rem] w-full text-sm"><thead><tr>{['الموظف','أيام معلومة','مناوبات','ساعات مخططة','ليلية','منشورة بأيام راحة'].map(label=><th className="p-2 text-start" key={label}>{label}</th>)}</tr></thead><tbody className="divide-y divide-slate-200">{report.staffing.rotations.map(row=><tr key={row.userId}><th scope="row" className="p-2 text-start">{row.name}</th><td>{fmtHr(row.recordedDays)} / {row.periodDays}</td><td>{fmtHr(row.shifts)}</td><td>{fmtHr(row.hours)}</td><td>{fmtHr(row.nights)}</td><td>{fmtHr(row.restDays)}</td></tr>)}</tbody></table></div></details>
    <div className="flex flex-wrap gap-2">
      {canExport&&<button className={hrButton} type="button" disabled={exporting} onClick={()=>void download()}>تصدير تقرير CSV</button>}
      {exportError&&<p role="alert" className="text-sm text-amber-900">{exportError}</p>}
      {RbacService.canOpenScreen(apiService.getCurrentUser(),'roster')&&<button type="button" className={hrButton} onClick={()=>navigateTo.emit('/roster')}><CalendarDays size={16} aria-hidden/>فتح جدول الدوام والمسودات</button>}
      {RbacService.canOpenScreen(apiService.getCurrentUser(),'reports')&&<button type="button" className={hrButton} onClick={()=>navigateTo.emit('/reports/hr')}>التقارير التفصيلية المتاحة للحساب</button>}
    </div>
    <p className="text-xs text-slate-600">التوقعات بعد نشر المسودة محفوظة في مركز الدوام؛ هذه اللوحة لا تعيد احتسابها أو تدّعي نتائجها.</p>
  </section></HrState>;
}

/** HR surfaces are scoped by the server on every read/write; the shell only
 * supplies an authorized entry point. No personnel records are cached offline. */
export function HrWorkspaceView({currentUser=apiService.getCurrentUser(),policyOnly=false}: {currentUser?: User;policyOnly?:boolean}) {
  const {isOnline}=useOnlineStatus(), revision=useLiveData(['users','roles','settings','roster','rosterPlans']);
  const accountScope=dataStore.workspaceEntryScope(currentUser.id);
  const options=useHrRead<HrOptions>('/api/v1/hr/options',JSON.stringify([accountScope,revision]),isOnline&&!!accountScope);
  const zone=stationTimeZone(apiService.getSettings().defaultTimezone)??'UTC';
  const today=stationWall(Date.now(),zone).date;
  const [station,setStation]=useState(''),[department,setDepartment]=useState(''),[tab,setTab]=useState<Tab>('requests'),[range,setRange]=useState({from:addDaysIso(today,-6),to:today});
  const [dirty,setDirty]=useState(false),[refresh,setRefresh]=useState(0);
  const [savingPolicy,setSavingPolicy]=useState(false);
  useUnsavedChangesGuard(dirty);
  useSettingsFormGuard(policyOnly&&dirty,policyOnly&&savingPolicy,()=>{setDirty(false);setRefresh(v=>v+1)});
  const scopes=options.data?.scopes??[], stations=[...new Map(scopes.map(s=>[s.stationId,s.stationName])).entries()];
  const stationId=stations.some(([id])=>id===station)?station:stations[0]?.[0]??'';
  const departments=scopes.filter(s=>s.stationId===stationId);
  const departmentId=departments.some(s=>s.departmentId===department)?department:departments[0]?.departmentId??'';
  const scope={stationId,departmentId};
  const rights=new Set(options.data?.rights??[]);
  const allowedTabs=tabs.filter(t=>(t.id!=='coverage'||rights.has('hr.reports_view'))&&(t.id!=='balances'||rights.has('hr.balance_view')));
  const active=policyOnly?'policy':allowedTabs.some(t=>t.id===tab)?tab:'requests';
  const valid=!!stationId&&!!departmentId&&!!range.from&&!!range.to&&range.from<=range.to&&range.to<=addDaysIso(range.from,30);
  async function move(fn:()=>void){if(!savingPolicy&&await confirmUnsavedDiscard(dirty)){setDirty(false);fn();}}
  // Data is cleared immediately on account, scope, or connectivity change by
  // useHrRead's key fencing; background refresh never restores an old scope.
  const stamp=JSON.stringify([accountScope,stationId,departmentId,range.from,range.to,revision,refresh,isOnline]);
  const [editScope,setEditScope]=useState(false);
  const changed=()=>setRefresh(v=>v+1);
  useEffect(()=>{setDirty(false)},[accountScope]);
  return <div className="grid min-w-0 gap-3" dir="rtl" data-midone-workspace="hr">
    {!policyOnly&&<header className="flex flex-wrap items-center justify-between gap-1"><div><h1 className="text-xl font-bold text-slate-900">الموارد البشرية</h1></div><div className="workspace-actions"><button type="button" className={hrButton} disabled={!isOnline} onClick={()=>void move(()=>{options.refresh();changed()})}><RefreshCw size={16} aria-hidden/>تحديث</button></div></header>}
    {!isOnline?<p role="status" className={hrPanel+' text-sm text-slate-700'}>أنت دون اتصال. لا تُخزن ملفات الموارد البشرية أو قراراتها على الجهاز؛ اتصل بالشبكة لمتابعة العمل.</p>:
      <HrState {...options}>
        {options.data&&<>
          {active==='coverage'&&<button type="button" aria-expanded={editScope||!valid} onClick={()=>setEditScope(!editScope)}
            className="min-h-11 rounded-lg border border-slate-200 bg-white px-3 py-2 text-start text-xs text-slate-700 wrap-anywhere">
            <strong className="text-blue-700">{editScope?'طي النطاق':'تغيير النطاق'}</strong> · {stations.find(([id])=>id===stationId)?.[1]} · {departments.find(row=>row.departmentId===departmentId)?.departmentName} · <bdi dir="ltr">{range.from} – {range.to}</bdi>
          </button>}
          <div hidden={active==='coverage'&&!editScope&&valid} className={hrPanel+' grid grid-cols-2 gap-x-2 gap-y-3 lg:grid-cols-4'} aria-label="نطاق الموارد البشرية">
          <h2 className="col-span-full text-sm font-bold text-slate-900">نطاق العرض <span className="font-normal text-slate-600">· {policyOnly?'المحطة والقسم':'المحطة والقسم والفترة'}</span></h2>
          <label className={hrLabel}>المحطة<select disabled={savingPolicy} className={hrField} value={stationId} onChange={e=>{const value=e.target.value;void move(()=>{setStation(value);setDepartment('')})}}>{stations.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
          <label className={hrLabel}>القسم<select disabled={savingPolicy} className={hrField} value={departmentId} onChange={e=>{const value=e.target.value;void move(()=>setDepartment(value))}}>{departments.map(s=><option key={s.departmentId} value={s.departmentId}>{s.departmentName}</option>)}</select></label>
          {!policyOnly&&<><label className={hrLabel}>من يوم<GregorianDateField className={hrField} type="date" value={range.from} onChange={e=>{const value=e.target.value;void move(()=>setRange(r=>({...r,from:value})))}}/></label>
          <label className={hrLabel}>إلى يوم<GregorianDateField className={hrField} type="date" value={range.to} onChange={e=>{const value=e.target.value;void move(()=>setRange(r=>({...r,to:value})))}}/></label></>}</div>
          {!policyOnly&&<FilterTabs<Tab> tabs={allowedTabs} active={active} label="أقسام الموارد البشرية" visibleOnMobile onChange={value=>void move(()=>setTab(value))}/>}
          {!valid?<p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">اختر نطاقًا صالحًا وفترة لا تتجاوز 31 يومًا.</p>:
            <div key={JSON.stringify([accountScope,stationId,departmentId,active])} className="grid min-w-0 gap-3">
              {active==='requests'&&<HrRequestsPanel scope={scope} range={range} stamp={stamp} onChanged={()=>{}} canReadAttachments={rights.has('hr.attachments_view')}/>}
              {active==='people'&&<HrPeoplePanel scope={scope} stamp={stamp} canEdit={rights.has('hr.profile_manage')} onDirty={setDirty}/>}
              {active==='coverage'&&<HrCoveragePanel scope={scope} range={range} stamp={stamp} canExport={rights.has('hr.reports_export')}/>}
              {active==='policy'&&<HrPolicyPanel scope={scope} stamp={stamp} canEdit={rights.has('hr.policy_manage')} onDirty={setDirty} onChanged={()=>{}} onSaving={setSavingPolicy}/>}
              {active==='balances'&&<HrBalancePanel scope={scope} stamp={stamp} canEdit={rights.has('hr.balance_manage')} onDirty={setDirty} onChanged={()=>{}} onOpenPolicy={()=>void move(()=>setTab('policy'))}/>}
            </div>}
        </>}
      </HrState>}
  </div>;
}
export default HrWorkspaceView;
