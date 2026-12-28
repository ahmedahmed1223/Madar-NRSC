import { useEffect, useMemo, useState } from 'react';
import { anchorIssue, scriptCues } from '../../shared/ografScript';
import { ArrowDown, ArrowUp, Copy, Eye, EyeOff, GripVertical, Plus, Trash2 } from 'lucide-react';
import { getApprovedGraphicsFields, type GraphicsLibraryItem } from '../../services/graphicsStudioDraftsApi';
import type { GraphicCheck } from '../../shared/editorialReadiness';
import { ografEditorialFieldsSchema, ografEditorialValuesMatch } from '../../shared/ografEditorialFields';
import { ografTimingError, type OgrafInstance, type PrimaryTiming } from '../../shared/ografInstances';
import type { ApprovedOgrafReference } from '../../shared/ografStory';
import { ApprovedOgrafFields, type ApprovedDefinition } from './ApprovedOgrafFields';
import { graphicTime, initialGraphicValues, type GraphicSources } from './ografInstanceDraft';
import { suggestedGraphic } from '../../shared/ografDefaults';
import { GraphicsRevisionComparison } from '../media/GraphicsRevisionComparison';
import { matchesQuery } from '../../shared/search';
import { OgrafSequence } from './OgrafSequence';
import { StoryGraphicsPreview, type StoryGraphicsWorkspace } from './StoryGraphicsPreview';
import { timingConflicts, type ChangeTiming } from './OgrafTimingTrack';

export type InstancesProps = {
  context: 'story' | 'segment' | 'news';
  type?: string;
  programId?: string;
  sources: GraphicSources;
  items: OgrafInstance[];
  duration?: number;
  primaryTiming?: PrimaryTiming;
  primaryCue?: OgrafInstance | null;
  workspace?: StoryGraphicsWorkspace;
  anchorScript?: { text: string; wpm?: number };
  onChange: (items: OgrafInstance[]) => void;
  onReadiness: (check: GraphicCheck) => void;
};

const input = 'mt-1 w-full min-w-0 min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900';
const icon = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-slate-100 disabled:opacity-40';
const keyOf = (ref: ApprovedOgrafReference) => ref.candidateId + ':' + ref.revision;

// Cache only in the current editor and request each revision once, even when many rows share it.
export function useDefinitions(references: ApprovedOgrafReference[]) {
  const [definitions, setDefinitions] = useState<Record<string, ApprovedDefinition | null>>({});
  const keys = [...new Set(references.map(keyOf))].filter(key => !(key in definitions)).sort().join(',');
  useEffect(() => {
    if (!keys) return;
    const controller = new AbortController();
    const pending = keys.split(',');
    const results: Record<string, ApprovedDefinition | null> = {};
    const load = async () => {
      while (!controller.signal.aborted && pending.length) {
        const key = pending.shift()!;
        const [id, revision] = key.split(':');
        try {
          const data = await getApprovedGraphicsFields(id, controller.signal);
          const fields = ografEditorialFieldsSchema.safeParse(data.fields);
          results[key] = data.revision === Number(revision) && fields.success
            ? { fields: fields.data, document: data.document } : null;
        } catch { results[key] = null; }
      }
    };
    void Promise.all([load(), load(), load()]).then(() => {
      if (!controller.signal.aborted) setDefinitions(current => ({ ...current, ...results }));
    });
    return () => controller.abort();
  }, [keys]);
  const retry = () => setDefinitions(current => Object.fromEntries(Object.entries(current).filter(([, value]) => value)));
  return { definitions, retry };
}

export function OgrafInstancesEditor({ items, onChange, context, type, programId, sources, duration, primaryTiming, primaryCue, editable, list, onReadiness, workspace, anchorScript }:
  InstancesProps & { editable: boolean; list?: GraphicsLibraryItem[] }) {
  const [activeId, setActiveId] = useState<string>();
  const [choice, setChoice] = useState('');
  const [dragged, setDragged] = useState<string>();
  const [query, setQuery] = useState('');
  const [compareId, setCompareId] = useState<string>();
  const selected = items.find(item => item.id === activeId) ?? items[0];
  const index = items.indexOf(selected);
  const chosen = list?.find(item => item.id === choice);
  const proposed = (item: GraphicsLibraryItem) => suggestedGraphic(item.editorial, context, type, programId);
  const choices = list?.filter(item => !query || matchesQuery(query, item.name, item.category))
    .sort((a,b) => Number(proposed(b)) - Number(proposed(a)) || Number(b.favorite ?? false) - Number(a.favorite ?? false));
  const currentTemplate = selected && list?.find(item => item.id === selected.reference.candidateId && item.revision === selected.reference.revision);
  const upgrade = currentTemplate?.templateId && list?.filter(item =>
    item.templateId === currentTemplate.templateId && item.revision > currentTemplate.revision).sort((a,b) => b.revision - a.revision)[0];
  const initialSources = { ...sources, mappings: chosen?.editorial?.mappings };
  const ref = chosen && { candidateId: chosen.id, revision: chosen.revision };
  const { definitions, retry } = useDefinitions([...items.map(item => item.reference),
    ...(primaryCue ? [primaryCue.reference] : []), ...(ref ? [ref] : [])]);
  const chosenFields = ref && definitions[keyOf(ref)]?.fields;
  const definition = selected && definitions[keyOf(selected.reference)];
  const lines = useMemo(() => scriptCues(anchorScript?.text ?? '', anchorScript?.wpm), [anchorScript?.text, anchorScript?.wpm]);
  const error = ografTimingError(items, duration, primaryTiming) ?? (anchorScript && anchorIssue(items, lines));
  const conflicts = timingConflicts(items, primaryTiming);
  const checks = items.map(item => {
    const fields = definitions[keyOf(item.reference)]?.fields;
    if (!fields) return 'unknown';
    const values = item.values.map(v => ({ ...v, text: v.text.trim() })).filter(v => v.text);
    return ografEditorialValuesMatch({ mode: 'static', values }, fields, true) ? 'complete' : 'incomplete';
  });
  const visibleChecks = checks.filter((_, i) => !items[i].hidden);
  const readiness = error || visibleChecks.includes('incomplete') ? 'incomplete'
    : visibleChecks.includes('unknown') ? 'unknown' : 'complete';
  useEffect(() => { onReadiness(readiness); }, [onReadiness, readiness]);

  function update(patch: Partial<OgrafInstance>) {
    if (!editable) return;
    if ('startMs' in patch && patch.startMs !== selected.startMs && !('scriptAnchor' in patch)) patch.scriptAnchor = undefined;
    onChange(items.map(row => row.id === selected.id ? { ...row, ...patch } : row));
  }
  const changeTiming: ChangeTiming = (id, timing) => {
    if (!editable || !items.some(item => item.id === id)) return;
    setActiveId(id);
    onChange(items.map(row => row.id === id ? { ...row, ...timing,
      scriptAnchor: timing.startMs === row.startMs ? row.scriptAnchor : undefined } : row));
  };
  function insert(item: Omit<OgrafInstance, 'id'>, at: number) {
    if (!editable || items.length >= 50) return;
    const id = crypto.randomUUID();
    onChange([...items.slice(0, at), { ...item, id }, ...items.slice(at)]);
    setActiveId(id);
  }
  function move(from: number, to: number) {
    if (!editable || from < 0 || from === to || to < 0 || to >= items.length) return;
    const next = items.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
    setActiveId(items[from].id);
  }
  const picker = editable && <div className="flex min-w-0 flex-wrap items-end gap-2">
      {!!list && list.length > 6 && <label className="min-w-0 basis-36 grow font-bold">بحث في القوالب
        <input type="search" className={input} value={query} onChange={e => { setQuery(e.target.value); setChoice(''); }}/>
      </label>}
      <label className="min-w-0 basis-44 grow font-bold">قالب العنصر
        <select className={input} disabled={!list?.length} value={choice} onChange={e => setChoice(e.target.value)}>
          <option value="">اختر من المكتبة المعتمدة</option>
          {choices?.map(item => <option key={item.id} value={item.id}>
            {proposed(item) ? 'مقترح · ' : ''}{item.favorite ? '★ ' : ''}{item.name} · مراجعة {item.revision}
          </option>)}
        </select>
      </label>
      <button type="button" disabled={!chosenFields || items.length >= 50} className="inline-flex min-h-11 items-center gap-1 rounded-lg bg-blue-700 px-3 font-bold text-white disabled:opacity-50"
        onClick={() => ref && chosenFields && insert({ reference: ref, values: initialGraphicValues(chosenFields, initialSources), layer: 1, hidden: false }, items.length)}>
        <Plus size={16} aria-hidden />إضافة جرافيك
      </button>
    </div>;
  const messages = <>
    {((ref && definitions[keyOf(ref)] === null) || (primaryCue && definitions[keyOf(primaryCue.reference)] === null) ||
      items.some(item => definitions[keyOf(item.reference)] === null)) &&
      <p role="alert" className="text-amber-800">تعذّر تحميل بعض القوالب. تبقى قيمها محفوظة.{' '}
        <button type="button" onClick={retry} className="min-h-10 underline">إعادة تحميل القوالب</button>
      </p>}
    {((ref && definitions[keyOf(ref)] === undefined) || (selected && definition === undefined)) &&
      <p role="status">جارٍ تحميل الحقول…</p>}
    {error && <p role="alert" className="text-rose-700">{error}</p>}
  </>;
  const primaryFields = primaryCue && definitions[keyOf(primaryCue.reference)]?.fields;
  const primaryReady = primaryCue === undefined || (primaryCue && primaryFields &&
    ografEditorialValuesMatch({ mode: 'static', values: primaryCue.values }, primaryFields, true));
  const sequence = !error && readiness === 'complete' && (primaryReady
    ? <OgrafSequence items={items} primary={primaryCue ?? undefined} definitions={definitions} />
    : <p>تحقّق من حقول القالب الأساسي وتوقيته قبل معاينة التتابع.</p>);
  const rows = selected &&
      <ol className="max-h-72 space-y-1 overflow-y-auto">
        {items.map((item, i) => {
          const template = list?.find(row => row.id === item.reference.candidateId && row.revision === item.reference.revision);
          return <li key={item.id} onDragOver={e => { if (dragged) e.preventDefault(); }}
            onDrop={e => { if (dragged) { e.preventDefault(); move(items.findIndex(row => row.id === dragged), i); setDragged(undefined); } }}
            className={'flex min-w-0 items-center rounded-lg border ' + (item === selected ? 'border-blue-400 bg-blue-50' : 'border-slate-200')}>
            {editable && <span draggable title="اسحب لترتيب العنصر" className="cursor-grab px-2 py-3"
              onDragStart={e => { e.dataTransfer.setData('text/plain', item.id); setDragged(item.id); }}
              onDragEnd={() => setDragged(undefined)}><GripVertical size={16} aria-hidden /></span>}
            <button type="button" aria-pressed={item === selected} onClick={() => setActiveId(item.id)}
              onKeyDown={e => {
                if (editable && e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
                  e.preventDefault(); move(i, i + (e.key === 'ArrowUp' ? -1 : 1));
                }
              }}
              className="min-h-11 min-w-0 flex-1 p-2 text-start">
              <span className="block truncate font-bold">{i + 1}. {template?.name || 'قالب مثبت'} · مراجعة {item.reference.revision}
                {item.hidden && ' · مخفي'}</span>
              <span className="block truncate">{item.values.map(v => v.text).join(' · ')}</span>
              <span>طبقة {item.layer} · {graphicTime(item)}</span>
              {conflicts.has(item.id) && <span className="block font-bold text-rose-700">تعارض على الطبقة</span>}
              {!item.hidden && checks[i] === 'incomplete' && <span className="block text-amber-800">أكمل الحقول المطلوبة وراجع أطوالها</span>}
              {!item.hidden && checks[i] === 'unknown' && <span className="block">الحقول غير متحقّقة</span>}
            </button>
          </li>;
        })}
      </ol>;
  const fields = selected && definition && <ApprovedOgrafFields key={selected.id + keyOf(selected.reference)} reference={selected.reference}
    definition={definition} inlinePreview={!!workspace && !selected.hidden} sources={{ ...sources, mappings: currentTemplate?.editorial?.mappings }} context={context} editable={editable}
    draft={{ mode: 'static', values: selected.values, start: '', end: '' }} onChange={draft => update({ values: draft.values })} />;
  const controls = selected && <>
      <p aria-live="polite" className="font-bold">العنصر {index + 1} من {items.length}</p>
      {editable && currentTemplate && upgrade && <details key={currentTemplate.id} className="min-w-0"
        onToggle={event => setCompareId(event.currentTarget.open ? currentTemplate.id : undefined)}>
        <summary className="cursor-pointer py-2 font-bold text-blue-800">مقارنة مع المراجعة {upgrade.revision}</summary>
        {compareId === currentTemplate.id && <GraphicsRevisionComparison key={currentTemplate.id + upgrade.id} left={currentTemplate} right={upgrade} />}
        <button type="button" className="min-h-11 text-blue-800 underline" onClick={() => { setChoice(upgrade.id); setQuery(''); }}>
          اختيار المراجعة {upgrade.revision} لتغيير القالب
        </button>
      </details>}
      {editable && <div className="flex flex-wrap items-center gap-1">
        <button type="button" className={icon} aria-label="تحريك العنصر لأعلى" title="تحريك لأعلى" disabled={!index} onClick={() => move(index, index - 1)}><ArrowUp size={17}/></button>
        <button type="button" className={icon} aria-label="تحريك العنصر لأسفل" title="تحريك لأسفل" disabled={index === items.length - 1} onClick={() => move(index, index + 1)}><ArrowDown size={17}/></button>
        <button type="button" className={icon + ' gap-1 px-2'} disabled={items.length >= 50}
          onClick={() => insert({ ...selected, values: selected.values.map(value => ({ ...value })) }, index + 1)}><Copy size={16}/>تكرار العنصر</button>
        <button type="button" className={icon + ' gap-1 px-2'} onClick={() => update({ hidden: !selected.hidden })}>
          {selected.hidden ? <><Eye size={16}/>إظهار العنصر</> : <><EyeOff size={16}/>إخفاء العنصر</>}
        </button>
        <button type="button" className={icon + ' gap-1 px-2 text-rose-700'} onClick={() => {
          onChange(items.filter(item => item.id !== selected.id));
          setActiveId((items[index + 1] ?? items[index - 1])?.id);
        }}><Trash2 size={16}/>إزالة العنصر</button>
        {ref && chosenFields && keyOf(ref) !== keyOf(selected.reference) && <button type="button" className="min-h-11 px-2 text-blue-800 underline"
          onClick={() => update({ reference: ref, values: initialGraphicValues(chosenFields, initialSources, selected.values) })}>
          تغيير القالب إلى {chosen?.name} · مراجعة {ref.revision} والاحتفاظ بالحقول المتوافقة
        </button>}
      </div>}
      {workspace && editable && <div role="group" aria-label="نمط دخول الظهور" className="flex gap-1 rounded-lg bg-slate-100 p-1">
        <button type="button" aria-pressed={selected.startMs === undefined}
          className="min-h-10 flex-1 rounded-md font-bold text-slate-700 aria-pressed:bg-white aria-pressed:text-teal-800"
          onClick={() => update({ startMs: undefined })}>يدوي</button>
        <button type="button" aria-pressed={selected.startMs !== undefined}
          className="min-h-10 flex-1 rounded-md font-bold text-slate-700 aria-pressed:bg-white aria-pressed:text-teal-800"
          onClick={() => update({ startMs: selected.startMs ?? 0,
            durationMs: selected.durationMs ?? Math.min(5000, duration ? Math.max(1, Math.floor(duration * 1000) - (selected.startMs ?? 0)) : 5000) })}>
          موقّت
        </button>
      </div>}
      {workspace && anchorScript && (lines.length > 0 || selected.scriptAnchor) && <label className="block">
        جملة دخول الجرافيك
        <select className={input + ' truncate'} disabled={!editable}
          value={selected.scriptAnchor ? anchorIssue([{ ...selected, hidden: false }], lines) ? 'stale' : selected.scriptAnchor.index : ''}
          onChange={event => {
            const line = event.target.value === '' ? undefined : lines[Number(event.target.value)];
            if (!line) return update({ scriptAnchor: undefined });
            const left = duration ? Math.floor(duration * 1000) - line.startMs : 86_400_000 - line.startMs;
            update({ startMs: line.startMs, scriptAnchor: line.anchor, durationMs: Math.min(selected.durationMs || 5000, left) });
          }}>
          <option value="">دون ارتباط بجملة</option>
          {selected.scriptAnchor && anchorIssue([{ ...selected, hidden: false }], lines) && <option value="stale" disabled>أعد اختيار الجملة</option>}
          {lines.map(({ text, startMs }, i) => <option key={i} value={i}
            disabled={startMs >= (duration || 86_400) * 1000}>{i + 1} · {startMs / 1000} ث · {text.slice(0, 85)}</option>)}
        </select>
        <span className="text-xs text-slate-600 dark:text-slate-300">بداية تقديرية حسب سرعة القراءة. تغيير وقت الدخول يدويًا يفصل الارتباط.</span>
      </label>}
      <div key={selected.id} className="grid min-w-0 gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,7rem),1fr))]">
        <label>الطبقة
          <input className={input} type="number" dir="ltr" min={0} max={99} readOnly={!editable}
            value={selected.layer} onChange={e => update({ layer: Number(e.target.value) })}/>
        </label>
        <label>الدخول بالثواني
          <input className={input} type="number" dir="ltr" placeholder="يدوي" min={0} step={0.001} max={86400} readOnly={!editable}
            value={selected.startMs === undefined ? '' : selected.startMs / 1000}
            onChange={e => update({ startMs: e.target.value ? Math.round(e.target.valueAsNumber * 1000) : undefined })}/>
        </label>
        <label>المدّة بالثواني
          <input className={input} type="number" dir="ltr" placeholder="يدوي" min={0.001} step={0.001} max={86400} readOnly={!editable}
            value={selected.durationMs === undefined ? '' : selected.durationMs / 1000}
            onChange={e => update({ durationMs: e.target.value ? Math.round(e.target.valueAsNumber * 1000) : undefined })}/>
        </label>
      </div>
  </>;
  if (workspace) return <fieldset dir="rtl" className="@container min-w-0 space-y-2 text-xs text-slate-700 dark:text-slate-200">
    <legend className="sr-only">عناصر الجرافيك · {items.length} من 50</legend>
    {messages}
    <div className="grid min-w-0 items-start gap-3 @[52rem]:grid-cols-[minmax(12rem,20%)_minmax(0,1fr)_minmax(15rem,25%)]">
      <div className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 dark:bg-slate-900">
        <h3 className="flex items-center justify-between gap-2 border-b border-slate-200 pb-2 text-sm font-bold">
          {context === 'news' ? 'ظهورات الخبر' : context === 'segment' ? 'ظهورات الفقرة' : 'ظهورات القصة'} <bdi>{items.length} / 50</bdi></h3>
        {!!items.length && <p className="font-bold">ظاهر {visibleChecks.length} · مخفي {items.length - visibleChecks.length}
          {!!visibleChecks.length && <span className="block">{readiness === 'complete' ? 'الحقول والتوقيت مكتملان'
            : readiness === 'incomplete' ? 'راجع الحقول والتوقيت' : 'لم يكتمل فحص الحقول'}</span>}
        </p>}
        {rows}
        {picker}
        {editable && items.length > 1 && <p className="text-slate-600 dark:text-slate-300">اسحب الظهور لتغيير الترتيب. تبقى أوقات الدخول ثابتة.</p>}
      </div>
      <div className="min-w-0 space-y-2">
        <StoryGraphicsPreview key={workspace.uploadId || 'graphics'} workspace={workspace} items={items} selected={selected}
          onTiming={editable ? changeTiming : undefined} primaryTiming={primaryTiming}
          definition={definition} duration={duration} onSelect={setActiveId} list={list} />
        {sequence}
      </div>
      <div className="min-w-0 space-y-2 rounded-xl border border-slate-200 bg-white p-3 dark:bg-slate-900">
        <h3 className="border-b border-slate-200 pb-2 text-sm font-bold">بيانات الظهور</h3>
        {selected ? <>
          <p className="font-bold"><bdi>{currentTemplate?.name || 'قالب مثبت'}</bdi> · مراجعة {selected.reference.revision}</p>
          {fields}
          {controls}
        </> : <p>اختر قالبًا من المكتبة وأضف ظهورًا لتعديل النص والتوقيت.</p>}
      </div>
    </div>
  </fieldset>;
  return <fieldset className="min-w-0 space-y-3 rounded-xl border border-slate-200 p-3 text-xs text-slate-700">
    <legend className="px-1 font-bold">عناصر الجرافيك · {items.length} من 50</legend>
    {picker}
    {messages}
    {sequence}
    {rows}
    {controls}
    {fields}
  </fieldset>;
}
