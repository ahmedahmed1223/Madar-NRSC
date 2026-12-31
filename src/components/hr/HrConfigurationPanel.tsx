import { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import type { HrApproval, HrLeavePolicy, HrLeaveType, HrLedger, HrLedgerKind, HrScope } from '../../shared/hrLeavePolicy';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { GregorianDateField } from '../common/GregorianDateReadback';
import { ChangingCount } from '../common/ChangingCount';
import { hrApprovalStages } from '../workflow/hrApprovalStages';
import { fmtHr, hrButton, hrField, hrLabel, hrPanel, hrPrimary, hrScopeQuery, hrUnit, HrEmpty, HrState, useHrRead, type HrEmployee } from './hrUi';

export type PolicyResponse={policy:HrLeavePolicy|null;periods:HrLeavePolicy[];canonicalZone:string};
const defaultType=():HrLeaveType=>({id:'ANNUAL',label:'سنوية',unit:'NONE',approval:'MANAGER',allowNegative:false});
const unitLabels={NONE:'دون رصيد',DAYS:'بالأيام الكاملة',MINUTES:'بالساعات (دقائق)'};
const approvers={MANAGER:'مدير القسم',HR:'الموارد البشرية',BOTH:'مدير القسم ثم الموارد البشرية'};
type PolicyDraft={periodFrom:string;periodTo:string;types:HrLeaveType[];holidays:string;workingDays?:number[]};
const toDraft=(policy:HrLeavePolicy|null):PolicyDraft=>({periodFrom:policy?.periodFrom??'',periodTo:policy?.periodTo??'',types:policy?.types??[defaultType()],
  holidays:policy?.holidays.join('\n')??'',workingDays:policy?.workingDays});

function ApprovalPreview({ approval }: { approval: HrApproval }) {
  const stages = hrApprovalStages(approval);
  return stages ? <ol aria-label="معاينة ترتيب الاعتماد" className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-slate-700">
    {['تقديم الطلب', ...stages.map(stage=>approvers[stage]), 'اعتماد نهائي'].map((label,index)=><li key={label} className="flex items-center gap-1.5">{index>0&&<span aria-hidden="true">←</span>}<span className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1">{label}</span></li>)}
  </ol> : <p role="alert" className="text-sm text-slate-700">مسار اعتماد غير معروف.</p>;
}

export function HrPolicyPanel({scope,stamp,canEdit,onDirty,onChanged,onSaving}: {scope:HrScope;stamp:string;canEdit:boolean;onDirty:(v:boolean)=>void;onChanged:()=>void;onSaving?:(v:boolean)=>void}) {
  const read=useHrRead<PolicyResponse>('/api/v1/hr/policy?'+hrScopeQuery(scope),stamp);
  const [draft,setDraft]=useState<PolicyDraft|null>(null),[revision,setRevision]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState(''),[success,setSuccess]=useState('');
  function set<K extends keyof PolicyDraft>(key:K,value:PolicyDraft[K]){setDraft(old=>old?{...old,[key]:value}:old);onDirty(true);}
  function updateType(index:number,patch:Partial<HrLeaveType>) {if(draft)set('types',draft.types.map((row,i)=>i===index?{...row,...patch}:row));}
  function edit() {setDraft(toDraft(read.data?.policy??null));setRevision(read.data?.policy?.version??0);setError('');setSuccess('');}
  async function save() {
    if(!draft||busy)return;
    const holidays=draft.holidays.split('\n').map(s=>s.trim()).filter(Boolean);
    if(!draft.periodFrom||!draft.periodTo||!draft.types.length||draft.types.some(t=>!t.id.trim()||!t.label.trim())){setError('حدد فترة الرصيد ونوعًا واحدًا على الأقل.');return;}
    const payload={stationId:scope.stationId,departmentId:scope.departmentId,revision,periodFrom:draft.periodFrom,periodTo:draft.periodTo,
      types:draft.types.map(t=>({...t,dailyMinutes:t.unit==='MINUTES'?t.dailyMinutes:undefined,accrual:t.unit==='NONE'?undefined:t.accrual})),holidays,workingDays:draft.workingDays};
    if(!await confirmDialog({title:'تأكيد سياسة الإجازات',message:'تؤثر هذه السياسة في الطلبات الجديدة ضمن الفترة المحددة. لا تغيّر رصيدًا افتتاحيًا أو طلبًا سابقًا.',confirmLabel:'حفظ السياسة',focusCancel:true}))return;
    setBusy(true);onSaving?.(true);setError('');
    try{await apiFetch('/api/v1/hr/policy',{method:'PUT',json:payload});setDraft(null);onDirty(false);setSuccess('حُفظت السياسة بإصدار جديد.');read.refresh();onChanged();}
    catch(error){setError(error instanceof Error?error.message:'تعذّر حفظ السياسة.');}
    finally{setBusy(false);onSaving?.(false);}
  }
  return <HrState {...read}>
    {read.data&&<section aria-label="سياسة الإجازات" className={hrPanel+' grid gap-4'}>
      <header className="flex flex-wrap items-start justify-between gap-2"><div><h2 className="text-lg font-bold text-slate-900">سياسة الإجازات والأرصدة</h2><p className="text-sm text-slate-600">تُحدد المؤسسة الأنواع والاستحقاقات ومسار الاعتماد. لا يفترض النظام رصيدًا أو أيام عطلة.</p><p className="text-xs text-slate-600">التوقيت المعتمد للخادم: <bdi>{read.data.canonicalZone}</bdi>؛ لا تُعاد كتابة الفترات السابقة.</p></div>
        {canEdit&&!draft&&<button className={hrPrimary} type="button" onClick={edit}>{read.data.policy?'تعديل السياسة':'تهيئة السياسة'}</button>}</header>
      {!read.data.policy&&!draft?<HrEmpty title="السياسة غير مهيأة">تظل طلبات الإجازة وفق السلوك السابق وتظل الأرصدة غير معروفة. {canEdit?"استخدم تهيئة السياسة أعلاه لتحديد فترة وأنواع الإجازات.":"يمكن للمخول بتهيئة السياسة إعداد الفترة وأنواع الإجازات."}</HrEmpty>:null}
      {read.data.policy&&!draft&&<><p className="text-sm">الإصدار {read.data.policy.version} · {read.data.policy.canonicalZone??'التوقيت السابق غير مثبت'} · <bdi dir="ltr">{read.data.policy.periodFrom} – {read.data.policy.periodTo}</bdi></p>
        <ul className="divide-y divide-slate-200">{read.data.policy.types.map(t=><li key={t.id} className="flex flex-wrap items-start justify-between gap-2 py-3"><strong className="break-words text-slate-900">{t.label}</strong><span className="text-sm text-slate-700">{unitLabels[t.unit]} · {approvers[t.approval]}</span><div className="basis-full"><ApprovalPreview approval={t.approval}/></div></li>)}</ul></>}
      {success&&<p role="status" className="rounded-lg bg-emerald-50 p-2 text-sm text-emerald-900">{success}</p>}
      {draft&&<form className="grid min-w-0 gap-4" onSubmit={e=>{e.preventDefault();void save();}}>
        <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2"><legend className="font-semibold">فترة الرصيد</legend>
          <label className={hrLabel}>بداية الفترة<GregorianDateField required type="date" className={hrField} value={draft.periodFrom} onChange={e=>set('periodFrom',e.target.value)}/></label>
          <label className={hrLabel}>نهاية الفترة<GregorianDateField required type="date" className={hrField} value={draft.periodTo} min={draft.periodFrom} onChange={e=>set('periodTo',e.target.value)}/></label></fieldset>
        <fieldset disabled={busy} className="grid min-w-0 gap-2"><legend className="font-semibold">أنواع الطلب وأسلوب الاعتماد</legend>
          {draft.types.map((type,index)=><div key={index} className="grid min-w-0 gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-2">
            <label className={hrLabel}>رمز النوع (أحرف لاتينية كبيرة)<input required maxLength={40} className={hrField} dir="ltr" value={type.id} onChange={e=>updateType(index,{id:e.target.value.toUpperCase()})}/></label>
            <label className={hrLabel}>اسم النوع بالعربية<input required maxLength={80} className={hrField} value={type.label} onChange={e=>updateType(index,{label:e.target.value})}/></label>
            <label className={hrLabel}>وحدة الخصم<select className={hrField} value={type.unit} onChange={e=>updateType(index,{unit:e.target.value as HrLeaveType['unit'],dailyMinutes:undefined,accrual:e.target.value==='NONE'?undefined:type.accrual})}>{Object.entries(unitLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
            <label className={hrLabel}>مسار الاعتماد<select className={hrField} value={type.approval} onChange={e=>updateType(index,{approval:e.target.value as HrApproval})}>{Object.entries(approvers).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
            <div className="sm:col-span-2"><ApprovalPreview approval={type.approval}/></div>
            {type.unit==='MINUTES'&&<label className={hrLabel}>عدد الدقائق بعطلة يوم كامل (اختياري)<input type="number" min={1} max={1440} className={hrField} value={type.dailyMinutes??''} onChange={e=>updateType(index,{dailyMinutes:e.target.value?Number(e.target.value):undefined})}/><span className="text-xs text-slate-600">إن لم تحددها، تُقبل طلبات الساعة فقط لهذا النوع.</span></label>}
            {type.unit!=='NONE'&&<label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={type.allowNegative} onChange={e=>updateType(index,{allowNegative:e.target.checked})}/>السماح بتجاوز الرصيد صراحة</label>}
            {type.unit!=='NONE'&&<fieldset className="space-y-2 sm:col-span-2"><legend className="font-semibold text-sm">جدول الاستحقاقات (اختياري)</legend><p className="text-xs text-slate-600">حدد التاريخ والكمية؛ يُعرض الاستحقاق للموظف ضمن الرصيد ويحتاج تسجيلًا صريحًا من المخول.</p>
              {(type.accrual??[]).map((entry,i)=><div key={i} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"><label className={hrLabel}>التاريخ<GregorianDateField type="date" required min={draft.periodFrom} max={draft.periodTo} className={hrField} value={entry.date} onChange={e=>updateType(index,{accrual:type.accrual?.map((a,n)=>n===i?{...a,date:e.target.value}:a)})}/></label><label className={hrLabel}>الكمية<input required className={hrField} type="number" min={1} step={1} max={10000000} value={entry.amount} onChange={e=>updateType(index,{accrual:type.accrual?.map((a,n)=>n===i?{...a,amount:Number(e.target.value)}:a)})}/></label><button type="button" className={hrButton} onClick={()=>updateType(index,{accrual:type.accrual?.filter((_,n)=>n!==i)})}>إزالة</button></div>)}
              <button type="button" className={hrButton} disabled={(type.accrual?.length??0)>=60} onClick={()=>updateType(index,{accrual:[...type.accrual??[],{date:draft.periodFrom,amount:1}]})}>إضافة تاريخ استحقاق</button>
            </fieldset>}
            <button type="button" className={hrButton} disabled={draft.types.length===1} onClick={()=>set('types',draft.types.filter((_,i)=>i!==index))}>إزالة النوع من المسودة</button>
          </div>)}
          <button type="button" className={hrButton+' justify-self-start'} disabled={draft.types.length>=30} onClick={()=>set('types',[...draft.types,{...defaultType(),id:'',label:''}])}><Plus size={16} aria-hidden/>إضافة نوع</button>
        </fieldset>
        <label className={hrLabel}>أيام العطل المستثناة (YYYY-MM-DD، تاريخ في كل سطر)<textarea rows={3} className={hrField+' py-2'} value={draft.holidays} onChange={e=>set('holidays',e.target.value)} disabled={busy}/></label>
        <fieldset disabled={busy} className="grid gap-2"><legend className="font-semibold">أيام الخصم</legend><label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={!!draft.workingDays} onChange={e=>set('workingDays',e.target.checked?[]:undefined)}/>تحديد أيام عمل مخصصة</label>
          {draft.workingDays&&<div className="flex flex-wrap gap-2">{['الأحد','الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'].map((label,index)=><label key={label} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm"><input type="checkbox" checked={draft.workingDays!.includes(index)} onChange={e=>set('workingDays',e.target.checked?[...draft.workingDays!,index]:draft.workingDays!.filter(day=>day!==index))}/>{label}</label>)}</div>}
          {!draft.workingDays&&<p className="text-sm text-slate-600">الخصم محسوب على أيام التقويم بعد استثناء العطل التي أدخلتها فقط.</p>}</fieldset>
        {error&&<p role="alert" className="rounded-lg border border-amber-200 p-2 text-sm text-amber-900">{error}</p>}
        <div className="flex flex-wrap gap-2"><button className={hrPrimary} type="submit" disabled={busy}>حفظ سياسة الإجازات</button><button className={hrButton} type="button" disabled={busy} onClick={()=>{setDraft(null);onDirty(false);setError('');}}>إلغاء</button></div>
      </form>}
    </section>}
  </HrState>;
}

const manualKind:Record<string,string>={OPENING:'افتتاح رصيد',GRANT:'منح',ACCRUAL:'استحقاق خارجي موثق',CARRYOVER:'ترحيل خارجي موثق',TRANSFER_OUT:'ترحيل إلى فترة',TRANSFER_IN:'ترحيل من فترة',ADJUSTMENT:'تسوية',CONSUME:'خصم إجازة',REVERSE:'عكس الإلغاء'};
const amounts=(kind:string,balance:number|null)=>balance===null?kind==='OPENING':kind!=='OPENING';

export function HrBalancePanel({scope,stamp,canEdit,onDirty,onChanged,onOpenPolicy}: {scope:HrScope;stamp:string;canEdit:boolean;onDirty:(v:boolean)=>void;onChanged:()=>void;onOpenPolicy:()=>void}) {
  const people=useHrRead<{rows:HrEmployee[];partial:boolean}>('/api/v1/hr/employees?'+hrScopeQuery(scope),stamp);
  const policy=useHrRead<PolicyResponse>('/api/v1/hr/policy?'+hrScopeQuery(scope),stamp);
  const [person,setPerson]=useState(''),[period,setPeriod]=useState(''),[type,setType]=useState(''),[kind,setKind]=useState<HrLedgerKind>('OPENING'),[amount,setAmount]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[success,setSuccess]=useState('');
  const [destination,setDestination]=useState(''),[transferAmount,setTransferAmount]=useState('');
  const transferRetry=useRef<{input:string;id:string}|undefined>(undefined);
  const retryId=useRef<{input:string;id:string}|undefined>(undefined);
  const employee=(people.data?.rows??[]).find(row=>row.id===person)??people.data?.rows[0];
  const selected=policy.data?.periods.find(p=>p.periodFrom===period)??policy.data?.policy;
  const types=selected?.types.filter(row=>row.unit!=='NONE')??[];
  const leaveType=types.find(row=>row.id===type)??types[0];
  const key=employee&&selected&&leaveType?{stationId:scope.stationId,departmentId:scope.departmentId,userId:employee.id,periodFrom:selected.periodFrom,typeId:leaveType.id}:null;
  const ledger=useHrRead<HrLedger>(key?'/api/v1/hr/ledger?'+hrScopeQuery(scope,{userId:key.userId,periodFrom:key.periodFrom,typeId:key.typeId}):'',stamp,!!key);
  const accrual=useHrRead<{rows:{date:string;amount:number;status:'DUE'|'POSTED'|'FUTURE'}[];policyVersion:number|null;revision:number;known:boolean;zone:string;today:string}>(key?'/api/v1/hr/ledger/accrual?'+hrScopeQuery(scope,{userId:key.userId,periodFrom:key.periodFrom,typeId:key.typeId}):'',stamp,!!key&&!!leaveType?.accrual?.length);
  async function postAccrual(row:{date:string;amount:number}){
    if(!key||!accrual.data?.policyVersion||!accrual.data.known||!canEdit||busy)return;
    if(!await confirmDialog({title:'تسجيل استحقاق مهيأ',message:'تسجيل '+row.amount+' '+hrUnit(leaveType?.unit)+' بتاريخ '+row.date+' للموظف '+employee?.name+' وفق السياسة، دون تكرار.',confirmLabel:'تسجيل الاستحقاق',focusCancel:true}))return;
    setBusy(true);setError('');setSuccess('');
    try{await apiFetch('/api/v1/hr/ledger/accrual',{method:'POST',json:{...key,date:row.date,policyVersion:accrual.data.policyVersion,revision:accrual.data.revision}});setSuccess('سُجّل الاستحقاق.');ledger.refresh();accrual.refresh();onChanged();}
    catch(e){setError(e instanceof Error?e.message:'تعذر تسجيل الاستحقاق.');accrual.refresh();}
    finally{setBusy(false);}
  }
  const destinations=policy.data?.periods.filter(p=>selected&&p.periodFrom>selected.periodFrom&&p.types.some(t=>t.id===leaveType?.id&&t.unit===leaveType?.unit))??[];
  const toPeriod=destinations.find(p=>p.periodFrom===destination);
  const destinationLedger=useHrRead<HrLedger>(key&&toPeriod?'/api/v1/hr/ledger?'+hrScopeQuery(scope,{userId:key.userId,periodFrom:toPeriod.periodFrom,typeId:key.typeId}):'',stamp,!!key&&!!toPeriod&&canEdit);
  async function transfer(){
    if(!key||!toPeriod||!ledger.data||!destinationLedger.data||busy||!canEdit)return;
    const value=Number(transferAmount);
    if(!Number.isSafeInteger(value)||value<=0||ledger.data.balance===null||destinationLedger.data.balance===null||value>ledger.data.balance){setError('حدد كمية كافية ورصيدًا معلومًا في كلتا الفترتين.');return;}
    const input={...key,toPeriodFrom:toPeriod.periodFrom,revision:ledger.data.revision,toRevision:destinationLedger.data.revision,amount:value};
    if(!await confirmDialog({title:'تأكيد الترحيل بين فترتين',message:employee?.name+' · '+value+' '+hrUnit(ledger.data.unit)+' من '+key.periodFrom+' إلى '+toPeriod.periodFrom+'؛ سيُخصم ويُضاف الرصيد في عملية واحدة.',confirmLabel:'ترحيل الرصيد',focusCancel:true}))return;
    const signature=JSON.stringify(input);
    if(transferRetry.current?.input!==signature)transferRetry.current={input:signature,id:crypto.randomUUID()};
    setBusy(true);setError('');setSuccess('');
    try{await apiFetch('/api/v1/hr/ledger/transfer',{method:'POST',json:{...input,operationId:transferRetry.current.id}});setTransferAmount('');setDestination('');onDirty(false);transferRetry.current=undefined;setSuccess('رُحّل الرصيد بين الفترتين.');ledger.refresh();destinationLedger.refresh();onChanged();}
    catch(error){setError(error instanceof Error?error.message:'تعذّر ترحيل الرصيد.');}
    finally{setBusy(false);}
  }
  const choices=Object.entries(manualKind).filter(([id])=>!['CONSUME','REVERSE','TRANSFER_OUT','TRANSFER_IN'].includes(id)&&amounts(id,ledger.data?.balance??null));
  const activeKind=choices.some(([id])=>id===kind)?kind:choices[0]?.[0] as HrLedgerKind|undefined;
  useEffect(()=>{setAmount('');setTransferAmount('');setDestination('');setError('');setSuccess('');onDirty(false);retryId.current=undefined;transferRetry.current=undefined;},[key?.userId,key?.periodFrom,key?.typeId]);
  async function submit(){
    if(!key||!ledger.data||!activeKind||busy||!canEdit)return;
    const value=Number(amount);
    if(!amount.trim()||!Number.isSafeInteger(value)){setError('أدخل كمية صحيحة بوحدة الرصيد المحددة.');return;}
    const input={...key,revision:ledger.data.revision,kind:activeKind,amount:value};
    if(!await confirmDialog({title:'تأكيد قيد الرصيد',message:employee?.name+' · '+manualKind[activeKind]+' · '+value+' '+hrUnit(ledger.data.unit)+'، هل تؤكد تسجيل القيد؟',confirmLabel:'تسجيل القيد',focusCancel:true}))return;
    const signature=JSON.stringify(input);
    if(retryId.current?.input!==signature)retryId.current={input:signature,id:crypto.randomUUID()};
    setBusy(true);setError('');setSuccess('');
    try{await apiFetch('/api/v1/hr/ledger',{method:'POST',json:{...input,operationId:retryId.current.id}});setAmount('');onDirty(false);retryId.current=undefined;setSuccess('سُجّل القيد في الرصيد.');ledger.refresh();accrual.refresh();onChanged();}
    catch(error){setError(error instanceof Error?error.message:'تعذّر تسجيل الرصيد.');}
    finally{setBusy(false);}
  }
  return <HrState loading={people.loading||policy.loading} error={people.error||policy.error} refresh={()=>{people.refresh();policy.refresh();}}>
    <section className={hrPanel+' grid gap-4'} aria-label="أرصدة الموظفين">
      <header><h2 className="text-lg font-bold text-slate-900">سجل الأرصدة</h2><p className="text-sm text-slate-600">كل رصيد مستقل للموظف والنوع والفترة. عدم معرفة الرصيد لا يعني صفرًا.</p></header>
      {!key?<HrEmpty title="لا يوجد رصيد مهيأ ضمن النطاق" action={<button type="button" className={hrButton+" shrink-0"} onClick={onOpenPolicy}>عرض سياسة الإجازات</button>}>يحتاج عرض الرصيد إلى موظف ونوع إجازة وفترة مهيأة. اختر قسمًا آخر أو راجع سياسة الإجازات؛ الرصيد غير المعروف ليس صفرًا.</HrEmpty>:<>
        <div className="grid gap-3 lg:grid-cols-3"><label className={hrLabel}>الموظف<select className={hrField} value={employee?.id} disabled={busy} onChange={e=>setPerson(e.target.value)}>{people.data?.rows.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        <label className={hrLabel}>الفترة<select className={hrField} value={selected?.periodFrom} disabled={busy} onChange={e=>setPeriod(e.target.value)}>{policy.data?.periods.map(row=><option key={row.periodFrom} value={row.periodFrom}>{row.periodFrom} – {row.periodTo}</option>)}</select></label>
        <label className={hrLabel}>النوع<select className={hrField} value={leaveType?.id} disabled={busy} onChange={e=>setType(e.target.value)}>{types.map(row=><option key={row.id} value={row.id}>{row.label}</option>)}</select></label></div>
        <HrState {...ledger}>{ledger.data&&<>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3"><h3 className="font-semibold">الرصيد المثبت</h3><ChangingCount value={fmtHr(ledger.data.balance)} className="text-xl font-bold tabular-nums text-slate-900"/><span className="text-sm text-slate-600">{hrUnit(ledger.data.unit)}</span></div>
          {canEdit&&<div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"><label className={hrLabel}>نوع القيد<select className={hrField} disabled={busy} value={activeKind} onChange={e=>{setKind(e.target.value as HrLedgerKind);onDirty(true);}}>{choices.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label><label className={hrLabel}>الكمية ({hrUnit(ledger.data.unit)})<input className={hrField} type="number" step={1} value={amount} disabled={busy} onChange={e=>{setAmount(e.target.value);onDirty(true);}}/></label><button className={hrPrimary} disabled={busy||!amount.trim()} type="button" onClick={()=>void submit()}>تسجيل القيد</button></div>}
          {error&&<p role="alert" className="text-sm text-amber-900">{error}</p>}{success&&<p role="status" className="text-sm text-emerald-900">{success}</p>}
          {!!leaveType?.accrual?.length&&<HrState {...accrual}>{accrual.data&&<section className="grid gap-2 rounded-xl border border-slate-200 p-3"><h3 className="font-semibold">الاستحقاقات المهيأة</h3><p className="text-xs text-slate-600">تاريخ الحساب: {accrual.data.today} · <bdi>{accrual.data.zone}</bdi>. لا تُسجل تلقائيًا.</p>{accrual.data.rows.map(row=><div key={row.date} className="flex flex-wrap justify-between gap-2 text-sm"><span>{row.date} · {row.amount} {hrUnit(leaveType.unit)} · {row.status==='POSTED'?'مسجّل':row.status==='FUTURE'?'مستقبلي':'مستحق'}</span>{canEdit&&accrual.data?.known&&row.status==='DUE'&&<button className={hrButton} type="button" disabled={busy} onClick={()=>void postAccrual(row)}>تسجيل</button>}</div>)}</section>}</HrState>}
          {canEdit&&destinations.length>0&&ledger.data.balance!==null&&<fieldset className="grid min-w-0 gap-2 rounded-xl border border-slate-200 p-3" disabled={busy}><legend className="px-2 font-semibold">ترحيل بين فترتين</legend>
            <label className={hrLabel}>الفترة المستقبلة<select className={hrField} value={destination} onChange={e=>{setDestination(e.target.value);onDirty(true);}}><option value="">حدد الفترة</option>{destinations.map(p=><option key={p.periodFrom} value={p.periodFrom}>{p.periodFrom} – {p.periodTo}</option>)}</select></label>
            {toPeriod&&<HrState {...destinationLedger}>{destinationLedger.data&&<><p className="text-sm text-slate-600">رصيد الفترة المستقبلة: {fmtHr(destinationLedger.data.balance)} {hrUnit(destinationLedger.data.unit)}</p><div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end"><label className={hrLabel}>كمية الترحيل<input className={hrField} type="number" min={1} step={1} max={ledger.data.balance} value={transferAmount} onChange={e=>{setTransferAmount(e.target.value);onDirty(true);}}/></label><button className={hrPrimary} type="button" disabled={!transferAmount||destinationLedger.data.balance===null} onClick={()=>void transfer()}>ترحيل الرصيد</button></div></>}</HrState>}
          </fieldset>}
          <h3 className="font-semibold">سجل القيود</h3>
          {!ledger.data.entries.length?<p className="text-sm text-slate-600">لا توجد قيود مسجلة.</p>:<div className="overflow-x-auto rounded-lg border border-slate-200" role="region" aria-label="جدول قيود الرصيد" tabIndex={0}><table className="min-w-[20rem] w-full text-start text-sm"><thead className="bg-slate-100"><tr><th scope="col" className="p-2 text-start">العملية</th><th scope="col" className="p-2 text-start">الكمية</th><th scope="col" className="p-2 text-start">التاريخ</th></tr></thead><tbody className="divide-y divide-slate-200">{ledger.data.entries.map(row=><tr key={row.operationId}><td className="p-2">{manualKind[row.kind]}</td><td className="p-2 tabular-nums">{fmtHr(row.amount)}</td><td className="p-2"><time dateTime={row.at}><bdi>{row.at.slice(0,10)}</bdi></time></td></tr>)}</tbody></table></div>}
        </>}</HrState>
      </>}
    </section>
  </HrState>;
}
