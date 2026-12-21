import { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { apiFetch } from '../../services/http';
import type { PrivateRehearsal } from '../../shared/newsDraftRecovery';
import { ografEditorialFieldsSchema, ografEditorialUsageSchema, ografEditorialValuesMatch } from '../../shared/ografEditorialFields';
import { OgrafRehearsalPreview } from './OgrafRehearsalPreview';

const candidates = z.object({ items: z.array(z.object({
  id: z.uuid(), draftId: z.string().min(1).max(128), revision: z.number().int().positive(),
  name: z.string(), fields: ografEditorialFieldsSchema,
})) });
type Candidate = z.infer<typeof candidates>['items'][number];

export function rehearsalFields(item: Candidate | undefined, value: PrivateRehearsal | null, headline: string) {
  if (!item || !value || item.id !== value.candidateId || item.revision !== value.revision) return null;
  const fields = item.fields.map(field => {
    const override = value.overrides.find(entry => entry.key === field.key);
    const text = override?.text ?? (field.key === 'title' ? headline : '');
    return { ...field, text, custom: !!override };
  });
  const values = fields.map(({ key, text }) => ({ key, text: text.trim() })).filter(entry => entry.text);
  const parsed = ografEditorialUsageSchema.safeParse({ mode: 'static', values });
  const complete = parsed.success && ografEditorialValuesMatch(parsed.data, item.fields, true);
  return { fields, values, complete };
}

export function PrivateOgrafRehearsal({ headline, value, onChange }: {
  headline: string;
  value: PrivateRehearsal | null;
  onChange: (next: PrivateRehearsal | null) => void;
}) {
  const [items, setItems] = useState<Candidate[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    setItems(undefined);
    void apiFetch<unknown>('/api/v1/graphics-studio/drafts/rehearsal/items', { signal: controller.signal, cache: 'no-store' })
      .then(response => {
        if (!controller.signal.aborted) setItems(candidates.parse(response).items);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [retry]);
  const selected = items?.find(item => item.id === value?.candidateId && item.revision === value.revision);
  const model = useMemo(() => rehearsalFields(selected, value, headline), [selected, value, headline]);
  if (!value && !items?.length) return null;

  function edit(key: string, text?: string) {
    if (!value) return;
    const overrides = value.overrides.filter(entry => entry.key !== key);
    if (text !== undefined) overrides.push({ key, text });
    onChange({ ...value, overrides, confirmedHeadline: null });
  }
  return <fieldset className="min-w-0 space-y-3 rounded-xl border border-slate-300 p-3 text-xs text-slate-700">
    <legend className="px-1 font-bold">بروفة خاصة</legend>
    <p>جرّب تصميمك على هذا الجهاز. افصل البروفة قبل حفظ الخبر على الخادم أو إرساله للمراجعة.</p>
    {!!items?.length && <label className="block font-bold">قالب البروفة
      <select className="mt-1 min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm font-normal"
        value={selected?.id ?? ''} onChange={event => {
          setOpen(false);
          const item = items.find(candidate => candidate.id === event.target.value);
          onChange(item ? { candidateId: item.id, revision: item.revision, overrides: [], confirmedHeadline: null } : null);
        }}>
        <option value="">دون بروفة</option>
        {items.map(item => <option key={item.id} value={item.id}>{item.name} · مراجعة {item.revision}</option>)}
      </select>
    </label>}
    {value && !selected && <div role="status">
      {failed ? 'تعذّر التحقق من البروفة.' : items ? 'نسخة البروفة غير متاحة لهذا الحساب حاليًا.' : 'جارٍ التحقق من النسخة…'}
      {(failed || items) && <button type="button" className="min-h-10 px-2 underline" onClick={() => setRetry(n => n + 1)}>إعادة الفحص</button>}
    </div>}
    {selected && model && value && <>
      {model.fields.map(field => <div key={field.key}>
        <label className="block font-bold">{field.label}{field.required ? ' (مطلوب)' : ''}
          <input dir="auto" type="text" value={field.text} maxLength={500} onChange={event => edit(field.key, event.target.value)}
            className="mt-1 min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm font-normal" />
        </label>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <span>{[...field.text.trim()].length} من {field.maxLength} حرفًا{field.minLength ? ' · الحد الأدنى ' + field.minLength : ''}</span>
          {field.key === 'title' && (field.custom
            ? <button type="button" className="min-h-10 underline" onClick={() => edit(field.key)}>استخدام عنوان الخبر</button>
            : <span>يتبع عنوان الشريط أو الخبر</span>)}
        </div>
      </div>)}
      {!model.complete && <p role="status" className="text-amber-800">أكمل الحقول المطلوبة وراجع أطوال النصوص للمعاينة.</p>}
      <button type="button" aria-expanded={open} disabled={!open && !model.complete}
        onClick={() => setOpen(current => !current)}
        className="min-h-11 rounded-lg border border-slate-300 px-3 font-bold disabled:opacity-50">
        {open ? 'إغلاق المعاينة' : 'معاينة الحركة'}
      </button>
      {open && <OgrafRehearsalPreview key={selected.id} draftId={selected.draftId}
        revision={selected.revision} values={model.values} />}
      <label className="flex min-h-11 items-center gap-2 font-bold">
        <input type="checkbox" checked={model.complete && value.confirmedHeadline === headline} disabled={!model.complete}
          onChange={event => onChange({ ...value, confirmedHeadline: event.target.checked ? headline : null })} />
        اعتماد للبروفة فقط
      </label>
      <p>هذا التأكيد خاص بهذه النسخة ونصوصها، ولا يعتمد القالب للمكتبة أو للبث.</p>
    </>}
    {value && <button type="button" className="min-h-10 font-bold underline" onClick={() => { setOpen(false); onChange(null); }}>
      إزالة قالب البروفة
    </button>}
  </fieldset>;
}
