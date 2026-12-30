import { confirmDialog } from '../../../services/dialogs';
import { EditorialPolicyEditor } from './EditorialPolicyEditor';
import type { StationPolicy } from '../../../shared/aiEditorialPolicy';
import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../../../services/http';
import { useUnsavedChangesGuard } from '../../../hooks/useUnsavedChangesGuard';
import { useSettingsFormGuard } from '../../../hooks/useSettingsFormGuard';
import { qualityDimensionLabels, qualityDimensions, type QualityDimension } from '../../../shared/aiStudioGovernance';

const AiQualityComparisonPanel = lazy(() => import('./AiQualityComparisonPanel'));

type Domain = 'news'|'programmes';
type Scope = { domain: Domain; stationId: string; departmentId: string };
type Version = { number: number; title: string; body: string; restoredFrom?: number; canPublish: boolean; status: 'draft'|'published'|'superseded'|'rejected'; rejectedAt?: string; createdAt: string; publishedAt?:string };
type Prompt = { key: string; title: string; domain: Domain; scope: Scope; revision: number; versions: Version[]; activeVersion: number|null; canEdit: boolean };
type Exemplar = { id: string; title: string; domain: Domain; material: string; rationale: string; revision: number; status: 'pending'|'approved'|'rejected' };
type Aggregate = { scope: Scope; suppressed: boolean; reviewCount: number; scores?: Record<QualityDimension,number> };
type RunEvaluation = { runLabel:'baseline'|'candidate-1'|'candidate-2'; modelLabel:string; promptKey?:string; promptVersion?:number };
type ComparisonRun = { evaluation:RunEvaluation; suppressed:boolean; reviewCount:number; scores?:Record<QualityDimension,number> };
type Comparison = { scope:Scope; sampleCount:number; runs:ComparisonRun[] };
type Snapshot = { revision: number; policies?: StationPolicy[]; scopes: Record<Domain,{stationId:string;departmentId:string}|null>; prompts: Prompt[]; exemplars: Exemplar[]; aggregates:Aggregate[]; comparisons: Comparison[]; permissions: Record<Domain,{manage:boolean;review:boolean}> };
const post = (action: object) => apiFetch<{ success: boolean; data?: Snapshot; error?: string }>('/api/v1/ai-studio/governance', { method: 'POST', body: JSON.stringify(action), headers: { 'Content-Type': 'application/json' } });
const panel = 'min-w-0 rounded-xl border border-slate-200 bg-white p-4';
const button = 'min-h-11 rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50';
const primary = 'min-h-11 rounded-xl bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50';
const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600';

/** A human-led editorial governance workspace. It never calls a model or sends samples to a provider. */
export function AiStudioQualityCenter({ onDirtyChange, inbox = false }: { inbox?: boolean; onDirtyChange?: (dirty: boolean) => void } = {}) {
  const [data, setData] = useState<Snapshot|null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'prompts'|'exemplars'|'quality'|'compare'>('prompts');
  const [selectedPrompt, setSelectedPrompt] = useState('');
  const [promptTitle, setPromptTitle] = useState('');
  const [promptBody, setPromptBody] = useState('');
  const [promptSample, setPromptSample] = useState('');
  const [domain, setDomain] = useState<Domain>('news');
  const [sampleChoice, setSampleChoice] = useState<Domain>('news');
  const sampleDomain = data?.permissions[sampleChoice].manage ? sampleChoice : data?.permissions.news.manage ? 'news' : 'programmes';
  const sampleScope = data?.scopes[sampleDomain];
  const [sampleTitle, setSampleTitle] = useState('');
  const [sampleMaterial, setSampleMaterial] = useState('');
  const [sampleRationale, setSampleRationale] = useState('');
  const [selectedSamples, setSelectedSamples] = useState<string[]>([]);
  const [scores, setScores] = useState<Record<QualityDimension,number>>({ citation:3, grounding:3, factualFidelity:3, arabic:3, usefulness:3 });
  const [runLabel, setRunLabel] = useState<RunEvaluation['runLabel']>('baseline');
  const [modelLabel, setModelLabel] = useState('');
  const [promptSelection, setPromptSelection] = useState('');
  useEffect(() => {
    if (!data) return;
    const allowed = [data.permissions.news.manage || data.permissions.programmes.manage || data.permissions.news.review || data.permissions.programmes.review,
      data.permissions.news.manage || data.permissions.programmes.manage || data.permissions.news.review || data.permissions.programmes.review,
      data.permissions.news.review || data.permissions.programmes.review,
      data.permissions.news.review || data.permissions.programmes.review];
    const currentIndex = ['prompts','exemplars','quality','compare'].indexOf(tab);
    if (!allowed[currentIndex]) setTab(allowed[1] ? 'exemplars' : 'quality');
  }, [data, tab]);
  const refresh = useCallback(async () => {
    try { const { data: next } = await apiFetch<{ data: Snapshot }>('/api/v1/ai-studio/governance'); setData(next); setError(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'تعذّر تحميل مركز الجودة.'); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const prompt = useMemo(() => data?.prompts.find(item => item.key === selectedPrompt && item.domain === domain), [data, selectedPrompt, domain]);
  const pending = data?.prompts.filter(item => data.permissions[item.domain].review
    && item.versions.some(v => v.status === 'draft' && v.canPublish)) ?? [];
  const [pendingOnly, setPendingOnly] = useState(inbox);
  const approved = data?.exemplars.filter(item => item.status === 'approved') ?? [];
  const selectedDomain = approved.find(item => item.id === selectedSamples[0])?.domain;
  const currentScope = data?.scopes[domain] ?? null;
  const editingVersion = (item: Prompt) => [...item.versions].reverse().find(v => v.status === 'draft')
    ?? item.versions.find(v => v.status === 'published');
  const loadVersion = (item: Prompt) => {
    const source = editingVersion(item);
    setPromptTitle(source?.title ?? item.title);
    setPromptBody(source?.body ?? '');
  };
  const draftDirty = !!prompt && prompt.canEdit && (promptTitle !== (editingVersion(prompt)?.title ?? prompt.title)
    || promptBody !== (editingVersion(prompt)?.body ?? ''));
  const newDraftDirty = !prompt && !!selectedPrompt && !!(promptTitle.trim() || promptBody.trim());
  const dirty = draftDirty || newDraftDirty;
  const { confirmDiscard } = useUnsavedChangesGuard(dirty, { message: 'لديك تعديل غير محفوظ للتعليمة. هل تريد مغادرة محررها؟' });
  useSettingsFormGuard(dirty, busy, () => {
    if (!prompt) { setSelectedPrompt(''); setPromptTitle(''); setPromptBody(''); return; }
    loadVersion(prompt);
  });
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  const save = async (action: object, updatePrompt = false) => {
    setBusy(true); setError('');
    try { const result = await post(action); if (!result.success) throw new Error(result.error || 'تعذّر حفظ الإجراء.'); if (result.data) {
        setData(result.data);
        const updated = updatePrompt && result.data.prompts.find(item => item.key === selectedPrompt && item.domain === domain);
        if (updated) loadVersion(updated);
      } else await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'تعذّر حفظ الإجراء.'); }
    finally { setBusy(false); }
  };
  const startPrompt = async (item: Prompt) => { if (!await confirmDiscard()) return; setSelectedPrompt(item.key); loadVersion(item); setDomain(item.domain); };
  const newPrompt = async () => { if (!await confirmDiscard()) return; const nextDomain = data?.permissions.news.manage ? 'news' : 'programmes'; setSelectedPrompt(`prompt-${crypto.randomUUID().slice(0,8)}`); setPromptTitle(''); setPromptBody(''); setDomain(nextDomain); };
  const selectTab = async (next: 'prompts'|'exemplars'|'quality'|'compare') => { if (next === tab || await confirmDiscard()) setTab(next); };
  const toggleSample = (id: string) => setSelectedSamples(current => current.includes(id) ? current.filter(v => v !== id) : current.length < 20 ? [...current,id] : current);
  const submitPrompt = () => { if (!selectedPrompt || !currentScope) return; void save({ action:'save-draft', key:selectedPrompt, title:promptTitle, body:promptBody, domain, scope:{ ...currentScope, domain }, expectedRevision:prompt?.revision ?? 0 }, true); };
  const submitQuality = () => {
    const [promptKey, version] = promptSelection ? promptSelection.split(':') : [];
    void save({ action:'review-samples', sampleIds:selectedSamples, evaluation:{ runLabel, modelLabel:modelLabel.trim(), ...(promptSelection ? { promptKey, promptVersion:Number(version) } : {}) }, rubric:scores, note:'' });
  };

  return <section dir="rtl" className="space-y-4" aria-label="إدارة التعليمات التحريرية وجودة الذكاء الاصطناعي">
    <header className="border-b border-slate-200 pb-3 text-slate-900">
      <h2 className="text-xl font-bold">{inbox ? 'مراجعة التعليمات التحريرية' : 'التعليمات التحريرية ومركز الجودة'}</h2>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-700">إدارة نسخ التعليمات ومراجعة أمثلة تحريرية مختارة وقياسها بشريًا أو مقارنة استجابات المزوّدين المصرّح بها.</p>
    </header>
    {!inbox && data?.policies?.map(policy => <EditorialPolicyEditor
      key={JSON.stringify([policy.stationId, policy.domain, policy.revision])} policy={policy} examples={approved}
      busy={busy} publish={action => void save(action)} />)}
    {!inbox && <nav data-madar-tabs className="flex flex-wrap gap-2" aria-label="أقسام مركز الجودة">{([['prompts','التعليمات'],['exemplars','الأمثلة التحريرية'],['quality','مراجعة الجودة'],['compare','مقارنة النماذج']] as const).filter(([id])=>id==='prompts'?data?.permissions.news.manage||data?.permissions.programmes.manage||data?.permissions.news.review||data?.permissions.programmes.review:id==='exemplars'?data?.permissions.news.manage||data?.permissions.programmes.manage||data?.permissions.news.review||data?.permissions.programmes.review:data?.permissions.news.review||data?.permissions.programmes.review).map(([id,label])=><button key={id} type="button" className={tab===id?primary:button} aria-pressed={tab===id} onClick={()=>void selectTab(id)}>{label}</button>)}</nav>}
    {error && <div role="alert" className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900">{error} <button className="underline" onClick={()=>void refresh()}>إعادة القراءة</button></div>}
    {!data && !error && <p role="status" className={panel}>جارٍ تحميل بيانات النطاق المصرّح…</p>}
    {data && tab==='prompts' && <div className={inbox ? 'grid gap-3' : 'grid gap-4 xl:grid-cols-[minmax(16rem,0.8fr)_minmax(0,1.5fr)]'}>
      <section className={panel}><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold">مكتبة التعليمات</h3>{!inbox&&(data.permissions.news.manage||data.permissions.programmes.manage)&&<button className={button} disabled={busy} onClick={newPrompt}>تعليمة جديدة</button>}</div>
        <label className="mt-2 flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={pendingOnly} onChange={e => setPendingOnly(e.target.checked)} />
          بانتظار مراجعتي ({pending.length})
        </label>
        {pendingOnly && pending.length === 0 && <p role="status" className="text-sm text-slate-600">لا توجد تعليمات تنتظر قرارك.</p>}
        <ul className="mt-3 space-y-2">{(pendingOnly ? pending : data.prompts).map(item=><li key={item.domain + ':' + item.key}><button disabled={busy} className={`${button} w-full text-start wrap-anywhere ${prompt === item ? "border-blue-500 bg-blue-50" : ""}`} aria-pressed={prompt === item} onClick={()=>startPrompt(item)}><span className="block font-bold">{item.title}</span><span className="text-xs text-slate-500">{item.domain==='news'?'الأخبار':'البرامج'} · {item.versions.length} نسخ · {item.activeVersion?`منشورة ${item.activeVersion}`:'غير منشورة'}</span></button></li>)}{!pendingOnly&&!data.prompts.length&&<li className="text-sm text-slate-600">لا توجد تعليمات محفوظة في نطاقك.</li>}</ul>
      </section>
      <section className={panel}><h3 className="font-bold">{!inbox && data.permissions[domain].manage ? 'محرر التعليمة' : 'مراجعة التعليمة'}</h3>
        {!selectedPrompt ? <p className="mt-2 text-sm text-slate-600">اختر تعليمة من المكتبة لمراجعة إصداراتها.</p> : !inbox && data.permissions[domain].manage && <>
        <div className="mt-3 grid gap-3 sm:grid-cols-2"><label className="text-sm font-semibold">الاسم<input className={`${input} mt-1`} value={promptTitle} disabled={busy} onChange={e=>setPromptTitle(e.target.value)} maxLength={100}/></label><label className="text-sm font-semibold">المجال<select className={`${input} mt-1`} value={domain} disabled={!!prompt || busy} onChange={e=>setDomain(e.target.value as Domain)}><option value="news" disabled={!data.permissions.news.manage}>الأخبار</option><option value="programmes" disabled={!data.permissions.programmes.manage}>البرامج</option></select></label><p className="text-xs text-slate-600 sm:col-span-2">النطاق محدد تلقائيًا بحسب محطة المستخدم وقسمه.</p></div>
        <label className="mt-3 block text-sm font-semibold">نص التعليمة<textarea className={`${input} mt-1 min-h-48`} value={promptBody} disabled={busy} onChange={e=>setPromptBody(e.target.value)} maxLength={8000} placeholder="اكتب تعليمات تحريرية قابلة للمراجعة…"/></label>
        <label className="mt-3 block text-sm font-semibold">عينة معاينة محلية<textarea className={`${input} mt-1 min-h-24`} value={promptSample} onChange={e=>setPromptSample(e.target.value)} maxLength={1500} placeholder="أدخل فقرة غير حساسة لرؤية التعليمات والعينة معًا…"/></label>
        <details className="mt-2 rounded-xl border border-slate-200 p-3"><summary className="min-h-11 cursor-pointer rounded-lg py-2 text-sm font-bold focus-visible:outline-2 focus-visible:outline-blue-600">معاينة محلية للتعليمة والعينة</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 font-sans text-sm text-slate-800 wrap-anywhere">{promptBody.trim()||'لم يُكتب نص التعليمة بعد.'}{promptSample.trim()?`\n\nعينة المحرر:\n${promptSample.trim()}`:''}</pre><p className="mt-2 text-xs text-slate-500">هذه معاينة محلية فقط؛ لا يجري استدعاء مزوّد أو إرسال محتوى.</p></details>
        <div className="mt-3 flex flex-wrap gap-2"><button className={primary} disabled={busy||!promptTitle.trim()||promptBody.trim().length<20||!currentScope||!data.permissions[domain].manage} onClick={submitPrompt}>{busy?'جارٍ الحفظ…':'حفظ كمسودة جديدة'}</button></div>
        </>}
        {prompt && <section className="mt-4 space-y-2" aria-label="سجل إصدارات التعليمة">
          <h4 className="font-bold">سجل الإصدارات</h4>
          <p className="text-sm">تظل النسخة المنشورة سارية حتى يعتمد مراجع آخر مسودة جديدة، بما فيها مسودة الاسترجاع.</p>
          {[...prompt.versions].reverse().map(v => <details key={prompt.domain + ':' + prompt.key + ':' + v.number} className="rounded-xl border border-slate-200 px-3 text-sm">
            <summary className="min-h-11 cursor-pointer py-3 font-bold wrap-anywhere">نسخة {v.number} · {v.title} · {v.status === 'published' ? 'منشورة' : v.status === 'draft' ? 'مسودة' : v.status === 'rejected' ? 'مرفوضة' : 'سابقة'}</summary>
            {v.restoredFrom && <p>مسترجعة من النسخة {v.restoredFrom}</p>}
            <p className="text-xs text-slate-600">حُفظت {new Date(v.createdAt).toLocaleString('ar')}
              {v.rejectedAt && ' · رُفضت ' + new Date(v.rejectedAt).toLocaleString('ar')}
                {v.publishedAt && ' · اعتُمدت ' + new Date(v.publishedAt).toLocaleString('ar')}</p>
            <p className="my-3 max-h-60 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 leading-6 wrap-anywhere">{v.body}</p>
            {v.status === 'draft' && prompt.activeVersion && <details className="mb-2">
                  <summary className="min-h-11 cursor-pointer py-2 font-semibold">مقارنة بالنسخة السارية {prompt.activeVersion}</summary>
                  <p className="max-h-52 overflow-auto whitespace-pre-wrap leading-7 wrap-anywhere">{prompt.versions.find(old => old.number === prompt.activeVersion)?.body ?? 'النص السابق غير متاح.'}</p>
                </details>}
                <div className="mb-3 flex flex-wrap items-center gap-2">
              {!inbox && prompt.canEdit && <button className={button} disabled={busy || dirty} onClick={() => {
                setPromptTitle(v.title); setPromptBody(v.body);
              }}>استعادة العنوان والنص للمحرر</button>}
              {v.status === 'draft' && v.canPublish && data.permissions[prompt.domain].review &&
                  <button className={button} disabled={busy || dirty} onClick={async () => {
                    if (await confirmDialog({ title: 'رفض مسودة التعليمة', message: 'ستُرفض النسخة ' + v.number + ' وتبقى النسخة السارية دون تغيير.',
                      confirmLabel: 'تأكيد الرفض', danger: true, focusCancel: true })) {
                      await save({ action: 'reject', key: prompt.key, domain: prompt.domain,
                        scope: prompt.scope, version: v.number, expectedRevision: prompt.revision }, true);
                    }
                  }}>رفض النسخة {v.number}</button>}
                {v.status !== 'rejected' && data.permissions[prompt.domain].review && (v.status !== 'draft' || v.canPublish
                ? <button className={button} disabled={busy || dirty} onClick={() => void save({
                  action: v.status === 'draft' ? 'publish' : 'revert', key: prompt.key, domain: prompt.domain,
                  scope: prompt.scope, version: v.number, expectedRevision: prompt.revision,
                }, true)}>{v.status === 'draft' ? 'اعتماد ونشر النسخة ' : 'إنشاء مسودة من النسخة '}{v.number}</button>
                : <p>تحتاج هذه المسودة إلى اعتماد مراجع آخر.</p>)}
            </div>
          </details>)}
        </section>}
      </section></div>}
    {data&&tab==='exemplars'&&<div className="grid gap-4 xl:grid-cols-2">{data.permissions[sampleDomain].manage&&<section className={panel}><h3 className="font-bold">إيداع مثال للمراجعة التحريرية</h3><p className="mt-1 text-xs text-slate-600">النطاق محدد تلقائيًا بحسب محطة المستخدم وقسمه.</p><div className="mt-3 grid gap-3"><label className="text-sm font-semibold">المجال<select className={`${input} mt-1`} value={sampleDomain} disabled={busy} onChange={e=>setSampleChoice(e.target.value as Domain)}><option value="news" disabled={!data.permissions.news.manage}>الأخبار</option><option value="programmes" disabled={!data.permissions.programmes.manage}>البرامج</option></select></label><label className="text-sm font-semibold">العنوان<input className={`${input} mt-1`} value={sampleTitle} onChange={e=>setSampleTitle(e.target.value)} maxLength={120}/></label><label className="text-sm font-semibold">المادة<textarea className={`${input} mt-1 min-h-32`} value={sampleMaterial} onChange={e=>setSampleMaterial(e.target.value)} maxLength={5000}/></label><label className="text-sm font-semibold">سبب اختيارها<textarea className={`${input} mt-1 min-h-20`} value={sampleRationale} onChange={e=>setSampleRationale(e.target.value)} maxLength={800}/></label><button className={primary} disabled={busy||!sampleTitle.trim()||sampleMaterial.trim().length<20||sampleRationale.trim().length<10||!sampleScope} onClick={async()=>{if(!sampleScope)return;await save({action:'submit-exemplar',title:sampleTitle,material:sampleMaterial,rationale:sampleRationale,domain:sampleDomain,scope:{...sampleScope,domain:sampleDomain}});setSampleTitle('');setSampleMaterial('');setSampleRationale('');}}>إرسال للمراجعة</button><p className="text-xs text-slate-500">تُحجب أنماط البريد والهاتف وعناوين الشبكة قبل الحفظ. تجنّب إدخال معلومات سرية أو غير لازمة.</p></div></section>}
      <section className={panel}><h3 className="font-bold">الأمثلة ضمن نطاقك</h3><ul className="mt-3 space-y-3">{data.exemplars.map(item=><li key={item.id} className="rounded-xl border border-slate-200 p-3"><div className="flex flex-wrap items-start justify-between gap-2"><strong>{item.title}</strong><span className="text-xs">{item.status==='approved'?'معتمدة':item.status==='pending'?'بانتظار المراجعة':'مرفوضة'}</span></div><p className="mt-2 whitespace-pre-wrap text-sm">{item.material}</p><p className="mt-1 text-xs text-slate-600">سبب الاختيار: {item.rationale}</p>{item.status==='pending'&&data.permissions[item.domain].review&&<div className="mt-2 flex gap-2"><button className={button} disabled={busy} onClick={()=>void save({action:'review-exemplar',id:item.id,expectedRevision:item.revision,decision:'approve',note:''})}>اعتماد المثال</button><button className={button} disabled={busy} onClick={()=>void save({action:'review-exemplar',id:item.id,expectedRevision:item.revision,decision:'reject',note:''})}>رفض</button></div>}</li>)}{!data.exemplars.length&&<li className="text-sm text-slate-600">لم تُودع أمثلة لهذا النطاق بعد.</li>}</ul></section></div>}
    {data&&tab==='quality'&&<div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(18rem,0.8fr)]"><section className={panel}><h3 className="font-bold">مراجعة عينات مختارة</h3><p className="mt-1 text-sm text-slate-600">اختر حتى 20 مثالًا معتمدًا من المجال نفسه، ثم أعد استخدام المجموعة نفسها لمقارنة المزوّد أو نسخة التعليمة. هذا تقييم يدوي فقط.</p><ul className="mt-3 max-h-72 space-y-2 overflow-auto">{approved.map(item=><li key={item.id}><label className="flex min-h-11 items-center gap-3 rounded-lg border border-slate-200 p-2 text-sm"><input type="checkbox" checked={selectedSamples.includes(item.id)} disabled={!!selectedDomain&&item.domain!==selectedDomain} onChange={e=>toggleSample(item.id)}/><span><b>{item.title}</b><span className="block text-xs text-slate-500">{item.domain==='news'?'الأخبار':'البرامج'}</span></span></label></li>)}{!approved.length&&<li className="text-sm text-slate-600">اعتمد أمثلة تحريرية أولًا لتتاح للمراجعة.</li>}</ul><div className="mt-4 grid gap-3 sm:grid-cols-2"><label className="text-sm font-semibold">وسم المقارنة<select className={`${input} mt-1`} value={runLabel} onChange={e=>setRunLabel(e.target.value as RunEvaluation['runLabel'])}><option value="baseline">خط الأساس</option><option value="candidate-1">مقارنة 1</option><option value="candidate-2">مقارنة 2</option></select></label><label className="text-sm font-semibold">المزوّد/النموذج<input className={`${input} mt-1`} value={modelLabel} onChange={e=>setModelLabel(e.target.value)} maxLength={100} placeholder="provider/model" /></label><label className="text-sm font-semibold sm:col-span-2">نسخة التعليمة المنشورة<select className={`${input} mt-1`} value={promptSelection} onChange={e=>setPromptSelection(e.target.value)}><option value="">دون تعليمة محددة</option>{data.prompts.filter(p=>p.domain===selectedDomain).flatMap(p=>p.versions.filter(v=>v.publishedAt).map(v=><option key={`${p.key}:${v.number}`} value={`${p.key}:${v.number}`}>{v.title} · نسخة {v.number}</option>))}</select></label>{qualityDimensions.map(key=><label key={key} className="text-sm font-semibold">{qualityDimensionLabels[key]}<select className={`${input} mt-1`} value={scores[key]} onChange={e=>setScores(s=>({...s,[key]:Number(e.target.value)}))}>{[1,2,3,4,5].map(n=><option key={n} value={n}>{n} / 5</option>)}</select></label>)}</div><button className={`${primary} mt-4`} disabled={busy||selectedSamples.length===0||modelLabel.trim().length<3||!/[/:]/.test(modelLabel)} onClick={submitQuality}>حفظ التقييم اليدوي</button></section>
      <section className={panel}><h3 className="font-bold">ملخص الجودة</h3><p className="mt-1 text-sm text-slate-600">يعرض متوسطًا جماعيًا فقط بعد خمس مراجعات على الأقل، دون ترتيب الموظفين.</p><div className="mt-3 space-y-3">{data.aggregates.map(item=><article key={`${item.scope.domain}:${item.scope.stationId}:${item.scope.departmentId}`} className="rounded-xl bg-slate-50 p-3"><strong>{item.scope.domain==='news'?'الأخبار':'البرامج'}</strong>{item.suppressed?<p className="mt-1 text-sm text-slate-600">النتيجة محجوبة حتى اكتمال خمس مراجعات. المتاح حاليًا: {item.reviewCount}.</p>:<dl className="mt-2 space-y-1">{qualityDimensions.map(key=><div className="flex justify-between gap-2 text-sm" key={key}><dt>{qualityDimensionLabels[key]}</dt><dd className="font-bold">{item.scores?.[key]} / 5</dd></div>)}</dl>}</article>)}{!data.aggregates.length&&<p className="text-sm text-slate-600">لا تتوفر صلاحية مراجعة جماعية في هذا النطاق.</p>}</div></section></div>}
    {data && tab === 'quality' && <QualityComparisons comparisons={data.comparisons} />}
    {data && tab === 'compare' && (
      <Suspense fallback={<p role="status" className={panel}>جارٍ تحميل لوحة المقارنة والمؤشرات…</p>}>
        <AiQualityComparisonPanel exemplars={approved} prompts={data.prompts} />
      </Suspense>
    )}
  </section>;
}

function QualityComparisons({ comparisons }: { comparisons: Comparison[] }) {
  return <section className={panel} aria-label="مقارنة المزوّدين ونسخ التعليمات">
    <h3 className="font-bold">مقارنة على مجموعة العينات نفسها</h3>
    <p className="mt-1 text-sm text-slate-600">تجميع يدوي حسب وسم التشغيل والمزوّد والنموذج ونسخة التعليمة. تُحجب النتائج حتى خمس مراجعات مستقلة لكل نتيجة؛ لا تظهر أسماء أو ملاحظات المراجعين.</p>
    <div className="mt-3 space-y-3">{comparisons.map((group, index) => <article key={`${group.scope.domain}:${index}`} className="rounded-xl border border-slate-200 p-3">
      <strong>{group.scope.domain === 'news' ? 'الأخبار' : 'البرامج'} · مجموعة من {group.sampleCount} أمثلة معتمدة</strong>
      <div className="mt-2 grid gap-3 lg:grid-cols-3">{group.runs.map((run, runIndex) => <div key={runIndex} className="rounded-lg bg-slate-50 p-3">
        <div className="font-semibold">{run.evaluation.runLabel === 'baseline' ? 'خط الأساس' : run.evaluation.runLabel === 'candidate-1' ? 'مقارنة 1' : 'مقارنة 2'}</div>
        <p className="mt-1 text-xs text-slate-600">{run.evaluation.modelLabel}{run.evaluation.promptVersion ? ` · التعليمة ${run.evaluation.promptKey} نسخة ${run.evaluation.promptVersion}` : ''}</p>
        {run.suppressed ? <p className="mt-2 text-sm text-slate-600">النتيجة محجوبة حتى اكتمال خمس مراجعات مستقلة.</p> : <dl className="mt-2 space-y-1">{qualityDimensions.map(key => <div className="flex justify-between gap-2 text-sm" key={key}><dt>{qualityDimensionLabels[key]}</dt><dd className="font-bold">{run.scores?.[key]} / 5</dd></div>)}</dl>}
      </div>)}</div>
    </article>)}{!comparisons.length && <p className="text-sm text-slate-600">لا توجد مقارنات محفوظة ضمن نطاقك.</p>}</div>
  </section>;
}
