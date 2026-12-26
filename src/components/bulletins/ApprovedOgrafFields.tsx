import { GraphicsPreview } from '../media/GraphicsCanvas';
import { useEffect, useState } from 'react';
import { approvedGraphicsPosterUrl, getApprovedGraphicsFields } from '../../services/graphicsStudioDraftsApi';
import type { GraphicCheck } from '../../shared/editorialReadiness';
import { ografEditorialFieldsSchema, ografEditorialUsageSchema, ografEditorialValuesMatch, type OgrafEditorialFields, type OgrafEditorialUsage } from '../../shared/ografEditorialFields';
import type { ApprovedOgrafReference } from '../../shared/ografStory';
import type { OgrafTemplateDocument } from '../../shared/ografTemplateDocument';
import { OgrafRehearsalPreview } from './OgrafRehearsalPreview';
import { graphicFieldChoices, sourceValue, type GraphicSources } from './ografInstanceDraft';

export type ApprovedDefinition = { fields: OgrafEditorialFields; document?: OgrafTemplateDocument };

export type StoryGrafDraft = {
  mode: 'static' | 'timed';
  values: OgrafEditorialUsage['values'];
  uploadId?: string;
  start: string;
  end: string;
};

type Props = {
  reference: ApprovedOgrafReference;
  draft: StoryGrafDraft | null | undefined;
  onChange: (draft: StoryGrafDraft) => void;
  editable: boolean;
  onReadiness?: (value: GraphicCheck) => void;
  uploadId?: string;
  context?: 'story' | 'segment' | 'news' | 'library';
  onDuplicate?: (document: OgrafTemplateDocument) => void;
  definition?: ApprovedDefinition;
  sources?: GraphicSources;
  inlinePreview?: boolean;
};

const inputClass = 'mt-1 min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900';

function ApprovedOgrafStill({ reference }: { reference: ApprovedOgrafReference }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  return <div className="space-y-2">
    <button type="button" aria-expanded={open} className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-3 text-xs font-bold text-slate-700"
      onClick={() => { setOpen(value => !value); setFailed(false); }}>{open ? 'إخفاء صورة القالب' : 'معاينة صورة القالب'}</button>
    {open && (failed ? <p role="status" className="text-xs text-slate-600">تعذّر عرض صورة المراجعة المعتمدة. لم تتغير الحقول المحفوظة.</p>
      : <figure className="w-full max-w-sm space-y-1">
        <img src={approvedGraphicsPosterUrl(reference.candidateId, reference.revision)}
          alt="صورة القالب المعتمد" onError={() => setFailed(true)} className="block h-auto w-full rounded-lg bg-slate-100" />
        <figcaption className="text-xs text-slate-600">صورة ثابتة للمراجعة {reference.revision}. لا تعرض قيم هذه المادة أو حركتها.</figcaption>
      </figure>)}
  </div>;
}

export function ApprovedOgrafFields({ reference, draft, onChange, editable, onReadiness, uploadId, context = 'story', onDuplicate, definition, sources, inlinePreview }: Props) {
  type Result = { document?: Awaited<ReturnType<typeof getApprovedGraphicsFields>>['document']; key: string; fields: OgrafEditorialFields | null; failed?: boolean };
  const key = JSON.stringify([reference.candidateId, reference.revision]);
  const [result, setResult] = useState<Result>();
  const [attempt, setAttempt] = useState(0);
  const [rehearsing, setRehearsing] = useState(false);
  useEffect(() => {
    if (definition) return;
    const controller = new AbortController();
    setRehearsing(false);
    setResult(undefined);
    void getApprovedGraphicsFields(reference.candidateId, controller.signal).then(response => {
      if (controller.signal.aborted) return;
      const parsed = response.revision === reference.revision && ografEditorialFieldsSchema.safeParse(response.fields);
      setResult({ key, document: parsed && parsed.success ? response.document : undefined, fields: parsed && parsed.success ? parsed.data : null });
    }).catch(() => { if (!controller.signal.aborted) setResult({ key, fields: null, failed: true }); });
    return () => controller.abort();
  }, [attempt, key, reference.candidateId, reference.revision, definition]);
  const active: Result | undefined = definition ? { ...definition, key } : result?.key === key ? result : undefined;
  const current = draft ?? { mode: 'static', start: '', end: '', values: [] };
  useEffect(() => {
    if (!onReadiness) return;
    if (!active?.fields) { onReadiness('unknown'); return; }
    const values = (draft?.values ?? []).map(field => ({ ...field, text: field.text.trim() })).filter(field => field.text);
    const usage = ografEditorialUsageSchema.safeParse({ mode: 'static', values });
    onReadiness(usage.success && ografEditorialValuesMatch(usage.data, active.fields, true) ? 'complete' : 'incomplete');
  }, [active, draft, onReadiness]);
  const exactVideo = uploadId && uploadId === current.uploadId;
  return <fieldset className="min-w-0 space-y-2 rounded-xl border border-slate-200 p-3">
    <legend className="px-1 text-xs font-bold text-slate-700">{sources ? 'حقول العنصر ومعاينته' : context === 'story' ? 'حقول القالب وتوقيته' : 'حقول القالب'}</legend>
    {!active && <p role="status" className="text-xs text-slate-600">جارٍ تحميل حقول المراجعة المعتمدة…</p>}
    {active?.failed && <p role="alert" className="text-xs text-slate-600">تعذّر جلب تعريف الحقول. لن تُحذف القيم المحفوظة.{' '}
      <button type="button" className="text-blue-700 underline" onClick={() => setAttempt(n => n + 1)}>إعادة محاولة تحميل الحقول</button>
    </p>}
    {active && !active.failed && !active.fields && <p className="text-xs text-slate-600">حقول هذه المراجعة غير متاحة للتحرير.</p>}
    <div className={sources ? 'grid min-w-0 items-start gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr))]' : 'space-y-2'}>
    {active?.document ? !inlinePreview && !rehearsing && <figure className="w-full max-w-lg">
      <GraphicsPreview key={key} document={active.document} values={draft?.values ?? []} />
      <figcaption className="text-xs text-slate-600">معاينة القالب بالقيم الحالية</figcaption>
    </figure> : <ApprovedOgrafStill key={key} reference={reference} />}
    {context === 'library' && active?.document && onDuplicate &&
      <button type="button" className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-900"
        onClick={() => onDuplicate(active.document)}>نسخ إلى مسوداتي</button>}
    {active?.fields && <div className="min-w-0 space-y-2">
      {active.fields.map(field => {
        const source = sources && sourceValue(field, sources);
        const choices = sources && editable && graphicFieldChoices(field, sources);
        const value = current.values.find(item => item.key === field.key)?.text ?? '';
        const setValue = (text: string) => onChange({ ...current, values: [...current.values.filter(item => item.key !== field.key),
          ...(text ? [{ key: field.key, text }] : [])] });
        return <div key={field.key}><label className="block text-xs font-bold text-slate-700">
        {field.label}{field.required ? ' (مطلوب للمراجعة)' : ''}
        <input className={inputClass} dir="auto" readOnly={!editable} maxLength={field.maxLength}
          value={value} onChange={event => setValue(event.target.value)} />
      </label>
      {choices && choices.length > 0 && <select aria-label={'تعبئة من بيانات المادة لحقل ' + field.label}
        value="" className="mt-1 min-h-10 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700"
        onChange={event => {
          const choice = choices.find(item => item.key === event.target.value);
          if (choice) setValue(choice.text);
        }}>
        <option value="">تعبئة من بيانات المادة</option>
        {choices.map(item => <option key={item.key} value={item.key}>{item.label} · {item.text}</option>)}
      </select>}
      {sources && <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
        <span>{[...value.trim()].length} من {field.maxLength} حرفًا{field.minLength ? ' · الحد الأدنى ' + field.minLength : ''}</span>
        {editable && source && source !== value && <button type="button" className="min-h-10 text-blue-800 underline"
          aria-label={'استخدام قيمة المصدر لحقل ' + field.label} onClick={() => setValue(source)}>استخدام قيمة المصدر</button>}
      </div>}
      </div>})}
    </div>}
    </div>
    {active?.fields && <>
      <button type="button" aria-expanded={rehearsing} className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-bold text-blue-800"
        onClick={() => setRehearsing(open => !open)}>
        {rehearsing ? 'إغلاق البروفة' : 'بروفة خارج الهواء'}
      </button>
      {rehearsing && <section key={key} aria-label="بروفة القالب خارج الهواء" className="w-full min-w-0 max-w-xl space-y-2 text-sm">
        <p className="text-xs text-slate-700">بروفة خارج الهواء للمراجعة {reference.revision}. بعد تعديل الحقول اضغط «تحديث النص» لتطبيقها على المعاينة.</p>
        <OgrafRehearsalPreview candidateId={reference.candidateId} revision={reference.revision}
          values={current.values.map(({ key, text }) => ({ key, text: text.trim() })).filter(value => value.text)} />
      </section>}
      {editable && (uploadId || current.mode === 'timed') && <label className="block text-xs font-bold text-slate-700">
        توقيت القالب
        <select className={inputClass} value={current.mode}
          onChange={event => onChange(event.target.value === 'timed'
            ? { ...current, mode: 'timed', uploadId }
            : { ...current, mode: 'static', uploadId: undefined, start: '', end: '' })}>
          <option value="static">بدون توقيت</option>
          <option value="timed" disabled={!uploadId}>ضمن اللقطة</option>
        </select>
      </label>}
      {current.mode === 'timed' && <>
        {!exactVideo && <p role="status" className="text-xs text-slate-600">تغيّر الفيديو أو لم تعد مدته متاحة. راجع التوقيت قبل الحفظ.</p>}
        {editable && uploadId && !exactVideo && <button type="button" className="text-xs text-blue-700 underline"
          onClick={() => onChange({ ...current, uploadId, start: '', end: '' })}>ضبط التوقيت للفيديو الحالي</button>}
        <div className="grid min-w-0 grid-cols-2 gap-2">
          <label className="min-w-0 text-xs font-bold text-slate-700">بداية القالب
            <input className={inputClass} dir="ltr" placeholder="00:01" readOnly={!editable || !exactVideo} value={current.start}
              onChange={e => onChange({ ...current, start: e.target.value })} />
          </label>
          <label className="min-w-0 text-xs font-bold text-slate-700">نهاية القالب
            <input className={inputClass} dir="ltr" placeholder="00:04" readOnly={!editable || !exactVideo} value={current.end}
              onChange={e => onChange({ ...current, end: e.target.value })} />
          </label>
        </div>
      </>}
      {context === 'library'
        ? <p className="text-xs text-slate-600">قيم التجربة مؤقتة. إغلاق المعاينة يمسحها، ونسخ القالب يحتفظ بتصميمه الأصلي.</p>
        : <p className="text-xs text-slate-600">تُحفظ القيم مع {context === 'story' ? 'القصة' : context === 'news' ? 'الخبر' : 'الفقرة'}، ولا تغيّر القالب المعتمد أو تشغّله.</p>}
    </>}
  </fieldset>;
}
