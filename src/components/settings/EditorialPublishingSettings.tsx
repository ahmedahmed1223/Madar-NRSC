import { SettingsChangeReview, type SettingChange } from './SettingsChangeReview';
import { FormSaveBar } from '../common/FormSaveBar';
import { SettingsDiscardButton } from './SettingsDiscardButton';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { useState } from 'react';
import { lintStylebook } from '../../shared/editorialStylebook';
import { Plus, Save, Trash2 } from 'lucide-react';
import { SINGLETON_ID } from '../../shared/collections';
import { NEWS_DRAFT_TITLE_UNDO_DEFAULT_MINUTES, NEWS_DRAFT_TITLE_UNDO_MAX_MINUTES, editorialPublishingError, emptyEditorialPublishing, MAX_STYLEBOOK_TERMS, type StylebookRules } from '../../shared/editorialStylebook';
import { apiService } from '../../services/api';
import { confirmSaved } from '../../services/confirmSave';
import { dataStore } from '../../services/dataStore';

const field = 'block w-full min-h-11 mt-1 rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white text-slate-900';
const read = () => apiService.getSettings().editorialPublishing ?? emptyEditorialPublishing();

// PostgreSQL JSON objects may arrive in a different key order from the form.
// Keep list order significant (rules and tags), but compare object contents.
function settingsSnapshot(value: unknown) {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
}


export function EditorialPublishingSettings() {
  const [baseline, setBaseline] = useState(read);
  const [stylebook, setStylebook] = useState(baseline.stylebook);
  const [sample, setSample] = useState('');
  const [draftTitleUndo, setDraftTitleUndo] = useState(baseline.draftTitleUndo);
  const [tags, setTags] = useState(() => baseline.preferredTags.join(' '));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const preferredTags = [...new Set(tags.split(/[\s,،]+/).filter(Boolean).map(tag => tag.startsWith('#') ? tag : `#${tag}`))];
  const undo = draftTitleUndo ?? { enabled: false, windowMinutes: NEWS_DRAFT_TITLE_UNDO_DEFAULT_MINUTES };
  const next = { preferredTags, stylebook, ...(draftTitleUndo ? { draftTitleUndo } : {}) };
  const undoChanged = settingsSnapshot(draftTitleUndo) !== settingsSnapshot(baseline.draftTitleUndo);
  const dirty = undoChanged || settingsSnapshot(stylebook) !== settingsSnapshot(baseline.stylebook) ||
    tags !== baseline.preferredTags.join(' ');
  const settingsLabel = undoChanged ? 'حفظ إعدادات التحرير' : 'حفظ دليل الأسلوب والوسوم';
  useSettingsFormGuard(dirty, saving);
  const discard = () => {
    const confirmed = dataStore.confirmedRow('settings', SINGLETON_ID);
    const current = confirmed ? (confirmed.d.editorialPublishing ?? emptyEditorialPublishing()) as typeof baseline : baseline;
    setBaseline(current);
    setStylebook(current.stylebook);
    setDraftTitleUndo(current.draftTitleUndo);
    setTags(current.preferredTags.join(' '));
    setError('');
  };
  const update = <K extends keyof StylebookRules>(key: K, value: StylebookRules[K]) => {
    setStylebook(previous => ({ ...previous, [key]: value }));
    setError('');
  };

  const changes: SettingChange[] = [];
  if (tags !== baseline.preferredTags.join(' ')) {
    changes.push({ key: 'tags', label: 'الوسوم المفضلة', before: baseline.preferredTags.join(' '), after: preferredTags.join(' '),
      revert: () => { setTags(baseline.preferredTags.join(' ')); setError(''); } });
  }
  if (undoChanged) {
    const describe = (option: typeof draftTitleUndo) => (option?.enabled ? 'مفعّل' : 'معطّل') +
      ' · ' + (option?.windowMinutes ?? NEWS_DRAFT_TITLE_UNDO_DEFAULT_MINUTES) + ' دقيقة';
    changes.push({ key: 'title', label: 'استعادة عنوان المسودة', before: describe(baseline.draftTitleUndo), after: describe(undo),
      revert: () => { setDraftTitleUndo(baseline.draftTitleUndo); setError(''); } });
  }
  const labels = { numbers: 'كتابة الأرقام', dates: 'صيغة التاريخ الرقمي', currencies: 'موضع رمز العملة', terms: 'العبارات والبدائل' };
  const examples: Record<string, string> = {
    keep: 'دون قاعدة', arab: '١٢٣', latn: '123', dmy: '22/11/2026', iso: '2026-11-22', 'code-before': 'USD 100', 'code-after': '100 USD',
  };
  const describeRule = (value: StylebookRules[keyof StylebookRules]) => typeof value === 'string' ? examples[value] :
    value.map(pair => (pair.term || 'عبارة فارغة') + ' ← ' + (pair.replacement || 'حذف')).join('، ');
  for (const key of Object.keys(labels) as (keyof StylebookRules)[]) {
    if (settingsSnapshot(baseline.stylebook[key]) === settingsSnapshot(stylebook[key])) continue;
    changes.push({ key, label: labels[key], before: describeRule(baseline.stylebook[key]), after: describeRule(stylebook[key]),
      revert: () => update(key, baseline.stylebook[key]) });
  }

  const save = async () => {
    if (saving || !dirty) return;
    if (settingsSnapshot(read()) !== settingsSnapshot(baseline)) {
      setError('تغيّر دليل الأسلوب لدى زميل آخر. أعد فتح الإعدادات لمراجعة النسخة الحالية.');
      return;
    }
    const problem = editorialPublishingError(next);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError('');
    try {
      apiService.saveSettings({ editorialPublishing: next });
      if (await confirmSaved('settings', SINGLETON_ID, undoChanged ? 'حُفظت إعدادات التحرير' : 'حُفظ دليل الأسلوب والوسوم')) {
        setBaseline(next);
        setDraftTitleUndo(next.draftTitleUndo);
        setTags(next.preferredTags.join(' '));
      }
      else setError('بانتظار تأكيد الخادم. أعد المحاولة إذا لم تُحفظ التغييرات.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذّر حفظ دليل الأسلوب');
    } finally {
      setSaving(false);
    }
  };

  return <section className="min-w-0 bg-white border border-slate-200 rounded-xl p-3 sm:p-4 space-y-4" aria-labelledby="editorial-stylebook-settings">
    <header className="space-y-1">
      <h2 id="editorial-stylebook-settings" className="font-bold text-slate-900">دليل الأسلوب والنشر الرقمي</h2>
      <p className="max-w-3xl text-sm leading-relaxed text-slate-700">بعد الحفظ تظهر القواعد للمحررين في جميع المحطات. يختار المحرر ما يطبّقه في الخبر.</p>
    </header>
    <SettingsChangeReview changes={changes} saving={saving}>
    <fieldset disabled={saving} className="min-w-0 space-y-4">
      <details className="rounded-lg border bg-slate-50 p-3 text-sm">
        <summary className="cursor-pointer font-bold">تجربة مسودة دليل الأسلوب</summary>
        <label>نص تجريبي لا يُحفظ<textarea className={field} maxLength={4000} value={sample} onChange={event => setSample(event.target.value)} /></label>
        {sample && <ul>{lintStylebook(sample, stylebook).map(hit =>
          <li key={hit.start + hit.label}>{hit.label} · {hit.original} ← {hit.replacement}</li>)}</ul>}
      </details>
      <label className="block text-sm font-medium">
        الوسوم المفضلة لـ X وTelegram
        <input className={field} value={tags} maxLength={1500} onChange={event => { setTags(event.target.value); setError(''); }} placeholder="#الأخبار #غرفة_الأخبار" />
      </label>
      <div className="grid gap-3 @xl/review:grid-cols-3">
        <label className="block text-sm font-medium">
          كتابة الأرقام
          <select className={field} value={stylebook.numbers} onChange={event => update('numbers', event.target.value as StylebookRules['numbers'])}>
            <option value="keep">دون قاعدة</option><option value="latn">123</option><option value="arab">١٢٣</option>
          </select>
        </label>
        <label className="block text-sm font-medium">
          صيغة التاريخ الرقمي
          <select className={field} value={stylebook.dates} onChange={event => update('dates', event.target.value as StylebookRules['dates'])}>
            <option value="keep">دون قاعدة</option><option value="dmy">22/11/2026</option><option value="iso">2026-11-22</option>
          </select>
        </label>
        <label className="block text-sm font-medium">
          موضع رمز العملة الدولي
          <select className={field} value={stylebook.currencies} onChange={event => update('currencies', event.target.value as StylebookRules['currencies'])}>
            <option value="keep">دون قاعدة</option><option value="code-before">USD 100</option><option value="code-after">100 USD</option>
          </select>
        </label>
      </div>
      <div className="space-y-2">
        <h3 className="font-semibold text-sm text-slate-900">العبارات الممنوعة والبدائل</h3>
        {stylebook.terms.map((rule, index) => <div key={index} className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
          <label className="col-span-full text-xs font-medium sm:col-span-1">العبارة {index + 1}
            <input className={field} value={rule.term} maxLength={80} onChange={event => update('terms', stylebook.terms.map((item, at) => at === index ? { ...item, term: event.target.value } : item))} />
          </label>
          <label className="text-xs font-medium">البديل {index + 1}
            <input className={field} value={rule.replacement} maxLength={120} onChange={event => update('terms', stylebook.terms.map((item, at) => at === index ? { ...item, replacement: event.target.value } : item))} placeholder="اتركه فارغاً للحذف" />
          </label>
          <button type="button" aria-label={`إزالة قاعدة العبارة ${index + 1}`} className="size-11 grid place-items-center rounded-lg text-rose-700 hover:bg-rose-50" onClick={() => update('terms', stylebook.terms.filter((_, at) => at !== index))}>
            <Trash2 className="size-4" aria-hidden="true" />
          </button>
        </div>)}
        <button type="button" disabled={stylebook.terms.length >= MAX_STYLEBOOK_TERMS} onClick={() => update('terms', [...stylebook.terms, { term: '', replacement: '' }])}
          className="inline-flex min-h-11 items-center gap-1.5 px-2 text-sm font-semibold text-blue-700 disabled:opacity-50">
          <Plus className="size-4" aria-hidden="true" /> إضافة قاعدة عبارة
        </button>
      </div>
      <fieldset className="space-y-3 border-t border-slate-200 pt-4">
        <legend className="text-sm font-semibold text-slate-900">استعادة عنوان مسودة خبر</legend>
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" checked={undo.enabled} onChange={event => {
            setDraftTitleUndo({ ...undo, enabled: event.target.checked }); setError('');
          }} />
          السماح لصاحب المسودة باستعادة عنوانه السابق بعد المراجعة
        </label>
        <label className="block max-w-56 text-sm font-medium">
          مهلة الاستعادة بالدقائق
          <input type="number" inputMode="numeric" min={1} max={NEWS_DRAFT_TITLE_UNDO_MAX_MINUTES} step={1}
            className={field} value={undo.windowMinutes || ''} onChange={event => {
              setDraftTitleUndo({ ...undo, windowMinutes: Number(event.target.value) }); setError('');
            }} aria-describedby="draft-undo-window-note" />
        </label>
        <p id="draft-undo-window-note" className="text-sm text-slate-600">المهلة الموصى بها {NEWS_DRAFT_TITLE_UNDO_DEFAULT_MINUTES} دقائق من حفظ تعديل العنوان.</p>
      </fieldset>
    </fieldset>
    </SettingsChangeReview>
    <FormSaveBar className="workspace-actions max-sm:pe-10 max-sm:[&_button]:px-2 max-sm:[&_button]:text-xs" saving={saving} error={error} status={dirty ? 'تغييرات غير محفوظة' : undefined}>
      <button type="button" disabled={saving || !dirty} onClick={() => void save()} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50">
      <Save className="size-4" aria-hidden="true" /> {saving ? 'جارٍ الحفظ…' : settingsLabel}
      </button>
      <SettingsDiscardButton disabled={saving || !dirty} onDiscard={discard} />
    </FormSaveBar>
  </section>;
}
