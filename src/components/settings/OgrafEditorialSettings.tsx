import { useEffect, useRef, useState } from 'react';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { apiService } from '../../services/api';
import { getApprovedGraphicsFields, listApprovedGraphics, saveGraphicDefaults, type GraphicsLibraryItem } from '../../services/graphicsStudioDraftsApi';
import { ApiError } from '../../services/http';
import { STORY_TYPES } from '../../shared/bulletins';
import { graphicSourceNames, segmentTypeNames, type GraphicDefaults } from '../../shared/ografDefaults';
import { ografEditorialFieldsSchema, type OgrafEditorialFields } from '../../shared/ografEditorialFields';

const empty: GraphicDefaults = { version: 0, news: false, mappings: [] };
const input = 'block mt-1 w-full min-w-0 min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900';
const errorText = 'تعذّر قراءة قوالب المحطة والقسم. تحقّق من صلاحية عرض الوسائط ثم أعد المحاولة.';

export function OgrafEditorialSettings() {
  const [items, setItems] = useState<GraphicsLibraryItem[]>();
  const [id, setId] = useState('');
  const [fields, setFields] = useState<OgrafEditorialFields>();
  const [draft, setDraft] = useState<GraphicDefaults>(empty);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [attempt, setAttempt] = useState(0);
  const pending = useRef<AbortController | null>(null);
  const selected = items?.find(item => item.id === id);
  const baseline = selected?.editorial ?? empty;
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  const discard = () => { setDraft(baseline); setError(''); };
  useSettingsFormGuard(dirty, saving, discard);
  useUnsavedChangesGuard(dirty);
  useEffect(() => {
    const controller = new AbortController();
    void listApprovedGraphics(controller.signal).then(result => {
      if (!controller.signal.aborted) setItems(result.items);
    }).catch(() => { if (!controller.signal.aborted) setError(errorText); });
    return () => { controller.abort(); pending.current?.abort(); };
  }, [attempt]);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    void getApprovedGraphicsFields(id, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      if (data.revision !== selected?.revision) throw new Error();
      setFields(ografEditorialFieldsSchema.parse(data.fields));
    }).catch(() => { if (!controller.signal.aborted) setError(errorText); });
    return () => controller.abort();
  }, [id, selected?.revision]);
  const edit = (patch: Partial<GraphicDefaults>) => {
    setDraft(current => ({ ...current, ...patch })); setMessage('');
  };
  const save = async () => {
    if (!selected || !dirty || !fields || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true); setError(''); setMessage('');
    try {
      const editorial = await saveGraphicDefaults(selected, draft, controller.signal);
      if (controller.signal.aborted) return;
      setItems(list => list?.map(item => item.id === id ? { ...item, editorial } : item));
      setDraft(editorial);
      setMessage('حُفظت الإعدادات لهذه المراجعة. تُطبّق عند إضافة عناصر جديدة.');
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof ApiError && failure.status === 409
        ? 'تغيّرت الإعدادات. راجع تعديلاتك ثم ألغها وأعد تحميل القوالب قبل الحفظ.'
        : 'تعذّر الحفظ. تحقّق من إتاحة القالب والبرنامج في محطتك.');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  };
  const station = apiService.getCurrentUser().stationId;
  const programs = apiService.getPrograms().filter(program => !program.deletedAt && !!station && program.stationId === station);
  return <section aria-label="اقتراحات الجرافيك ومصادر الحقول" className="mt-5 min-w-0 space-y-3 border-t border-slate-200 pt-4 text-sm">
    <h3 className="font-bold">اقتراحات الجرافيك ومصادر الحقول</h3>
    <p className="text-xs text-slate-700">تُقترح القوالب لمحرّري المحطة والقسم. يختار المحرّر ما يضيفه، ويستطيع تعديل كل قيمة.</p>
    {error && <p role="alert" className="text-rose-700">{error}</p>}
    {message && <p role="status" className="text-emerald-800">{message}</p>}
    <label className="block">المراجعة المعتمدة
      <select className={input} value={id} disabled={dirty || saving || !items?.length} onChange={e => {
        const next = items?.find(item => item.id === e.target.value);
        setDraft(next?.editorial ?? empty); setId(next?.id ?? ''); setFields(undefined); setError(''); setMessage('');
      }}>
        <option value="">{items?.length === 0 ? 'لا توجد قوالب معتمدة' : 'اختر قالبًا'}</option>
        {items?.map(item => <option key={item.id} value={item.id}>{item.name} · مراجعة {item.revision}</option>)}
      </select>
    </label>
    {fields && <fieldset className="min-w-0 space-y-3" disabled={saving}>
      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={draft.news}
        onChange={event => edit({ news: event.target.checked })}/>اقتراح القالب في الأخبار</label>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="min-w-0">نوع قصة النشرة
          <select className={input} value={draft.storyType ?? ''} onChange={e => edit({ storyType: (e.target.value || undefined) as GraphicDefaults['storyType'] })}>
            <option value="">بدون اقتراح</option><option value="*">كل القصص</option>
            {STORY_TYPES.map(type => <option key={type.id} value={type.id}>{type.name}</option>)}
          </select>
        </label>
        <label className="min-w-0">نوع فقرة الحلقة
          <select className={input} value={draft.segmentType ?? ''} onChange={e => edit({
            segmentType: (e.target.value || undefined) as GraphicDefaults['segmentType'],
            programId: e.target.value ? draft.programId : undefined,
          })}>
            <option value="">بدون اقتراح</option><option value="*">كل الفقرات</option>
            {Object.entries(segmentTypeNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="min-w-0">البرنامج
          <select className={input} disabled={!draft.segmentType} value={draft.programId ?? ''} onChange={e => edit({ programId: e.target.value || undefined })}>
            <option value="">كل برامج المحطة</option>
            {programs.map(program => <option key={program.id} value={program.id}>{program.name}</option>)}
          </select>
        </label>
      </div>
      <p className="text-xs text-slate-700">عند إضافة عنصر، ينسخ مدار القيمة المتاحة في المادة. يتوفر عنوان النشرة في القصص، وبيانات الحلقة في فقراتها، واسم المراسل في التقرير المكلّف به. تظل القيم المحفوظة كما هي عند تعديل المصدر.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map(field => <label key={field.key} className="min-w-0">مصدر حقل {field.label}
          <select className={input} value={draft.mappings.find(item => item.key === field.key)?.source ?? ''}
            onChange={event => {
              const source = event.target.value as keyof typeof graphicSourceNames;
              edit({ mappings: [...draft.mappings.filter(entry => entry.key !== field.key), ...(source ? [{ key: field.key, source }] : [])] });
            }}>
            <option value="">تلقائي حسب اسم الحقل</option>
            {Object.entries(graphicSourceNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>)}
      </div>
      <button type="button" disabled={!dirty} onClick={() => void save()} className="min-h-11 rounded-lg bg-blue-700 px-3 font-bold text-white disabled:opacity-50">
        {saving ? 'جارٍ الحفظ…' : 'حفظ اقتراحات القالب'}
      </button>
      {dirty && <button type="button" className="min-h-11 px-3 text-blue-800 underline" onClick={discard}>إلغاء التعديلات</button>}
    </fieldset>}
    {!dirty && <button type="button" className="min-h-11 text-blue-800 underline" onClick={() => {
      setItems(undefined); setFields(undefined); setId(''); setDraft(empty); setError(''); setMessage(''); setAttempt(n => n + 1);
    }}>إعادة تحميل القوالب</button>}
  </section>;
}
