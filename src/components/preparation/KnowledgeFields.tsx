import { ExternalLink, Plus, X } from 'lucide-react';
import { useRef } from 'react';
import { blankKnowledge, knowledgeLines, knowledgeNames, type EditorialKnowledge, type KnowledgeKind } from '../../shared/editorialKnowledge';

const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-base font-normal text-slate-900';
const button = 'inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-blue-800 hover:bg-blue-50';

export function KnowledgeFields({ value, onChange, fixed }: { value?: EditorialKnowledge; fixed: boolean; onChange: (value?: EditorialKnowledge) => void }) {
  const pending = useRef<Partial<Record<KnowledgeKind, EditorialKnowledge>>>({});
  const remove = (label: string, action: () => void) => <button type="button" className={button} aria-label={'إزالة ' + label} onClick={action}>
    <X size={16} aria-hidden />إزالة
  </button>;
  const add = (label: string, action: () => void) => <button type="button" className={button} onClick={action}>
    <Plus size={16} aria-hidden />إضافة {label}
  </button>;
  const details = value?.kind === 'claim' ? value.evidence : value?.kind === 'explainer' ? value.axes : [];
  const rowName = value?.kind === 'claim' ? 'الدليل' : 'المحور';
  const changeRows = (rows: string[]) => {
    if (value?.kind === 'claim') onChange({ ...value, evidence: rows });
    if (value?.kind === 'explainer') onChange({ ...value, axes: rows });
  };
  return <fieldset className="min-w-0 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm font-semibold text-slate-800">
    <legend>القالب المعرفي</legend>
    <select aria-label="نوع القالب المعرفي" className={input} value={value?.kind ?? ''} required
      onChange={event => {
        if (value) pending.current[value.kind] = value;
        const kind = event.target.value as KnowledgeKind;
        onChange(pending.current[kind] ?? blankKnowledge(kind));
      }}
      disabled={fixed}>
      <option value="" disabled>اختر نوع القالب</option>
      {Object.entries(knowledgeNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select>
    {value?.kind === 'claim' && <>
      <label className="block">الادعاء<input className={input} required maxLength={420} value={value.claim}
        onChange={event => onChange({ ...value, claim: event.target.value })} /></label>
      <label className="block">نتيجة التحقق<input className={input} required maxLength={420} value={value.conclusion}
        onChange={event => onChange({ ...value, conclusion: event.target.value })} /></label>
    </>}
    {value?.kind === 'explainer' && <label className="block">السؤال<input className={input} required maxLength={420} value={value.question}
      onChange={event => onChange({ ...value, question: event.target.value })} /></label>}
    {details.map((text, index) => <div key={index} className="flex items-end gap-2">
      <label className="min-w-0 flex-1">{rowName} {index + 1}<input className={input} required maxLength={420} value={text}
        onChange={event => changeRows(details.map((v, i) => i === index ? event.target.value : v))} /></label>
      {details.length > 1 && remove(rowName + ' ' + (index + 1), () => changeRows(details.filter((_, i) => i !== index)))}
    </div>)}
    {details.length > 0 && details.length < 8 && add(value?.kind === 'claim' ? 'دليل' : 'محور', () => changeRows([...details, '']))}
    {value?.kind === 'metrics' && <>
      {value.indicators.map((row, index) => <div key={index} className="grid gap-2 sm:grid-cols-2">
        {(['name', 'value', 'unit', 'period'] as const).map(key => <label key={key}>
          {{ name: 'المؤشر', value: 'القيمة', unit: 'الوحدة', period: 'الفترة' }[key]} {index + 1}
          <input className={input} required maxLength={key === 'value' || key === 'unit' ? 60 : 120} value={row[key]}
            onChange={event => onChange({ ...value, indicators: value.indicators.map((v, i) => i === index ? { ...v, [key]: event.target.value } : v) })} />
        </label>)}
        {value.indicators.length > 1 && remove('المؤشر ' + (index + 1), () => onChange({ ...value, indicators: value.indicators.filter((_, i) => i !== index) }))}
      </div>)}
      {value.indicators.length < 8 && add('مؤشر', () => onChange({ ...value, indicators: [...value.indicators, { name: '', value: '', unit: '', period: '' }] }))}
    </>}
    {value && <>
      {value.references.map((reference, index) => <div className="grid gap-2 border-t border-slate-200 pt-2" key={index}>
        <label>اسم المرجع {index + 1}<input className={input} required maxLength={120} value={reference.label}
          onChange={event => onChange({ ...value, references: value.references.map((v, i) => i === index ? { ...v, label: event.target.value } : v) })} /></label>
        <label>رابط المرجع {index + 1}<input type="url" dir="ltr" placeholder="https://" className={input} required maxLength={1024} value={reference.url}
          onChange={event => onChange({ ...value, references: value.references.map((v, i) => i === index ? { ...v, url: event.target.value } : v) })} /></label>
        {value.references.length > 1 && remove('المرجع ' + (index + 1), () => onChange({ ...value, references: value.references.filter((_, i) => i !== index) }))}
      </div>)}
      {value.references.length < 8 && add('مرجع', () => onChange({ ...value, references: [...value.references, { label: '', url: '' }] }))}
    </>}
  </fieldset>;
}

export function KnowledgePreview({ value }: { value: EditorialKnowledge }) {
  return <div className="space-y-1 text-sm text-slate-800">
    <strong>{knowledgeNames[value.kind]}</strong>
    {knowledgeLines(value).map((line, i) => <p key={i} className="wrap-anywhere">{line}</p>)}
    <KnowledgeReferences value={value} />
  </div>;
}

export function KnowledgeReferences({ value }: { value: EditorialKnowledge }) {
  return <div className="flex flex-wrap gap-x-3">
    {value.references.map((ref, i) => <a className="inline-flex min-h-9 items-center gap-1 wrap-anywhere text-xs font-semibold text-blue-800 underline"
      href={ref.url} target="_blank" rel="noopener noreferrer" key={i}><ExternalLink size={14} aria-hidden />{ref.label}</a>)}
  </div>;
}
