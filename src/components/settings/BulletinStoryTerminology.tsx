import { useId, useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { apiService } from '../../services/api';
import { newId } from '../../shared/ids';
import {
  BULLETIN_STORY_CODE_MAX, bulletinStoryChoices, bulletinStoryTypesOf, bulletinTypeSettingsError,
  normalizeBulletinStoryCode, type BulletinTypeSettings, type StoryType,
} from '../../shared/bulletins';
import { Modal } from '../common/Modal';
import { BulletinFieldSettings } from './BulletinFieldSettings';
import { SettingsDiscardButton } from './SettingsDiscardButton';

const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900';
const primary = 'inline-flex min-h-11 items-center gap-2 justify-self-start rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50';
const emptyDraft = { name: '', code: '', base: 'READER' as StoryType };
type Draft = typeof emptyDraft;
type Choice = ReturnType<typeof bulletinStoryChoices>[number];

export function BulletinStoryTerminology({ settings, canEdit, busy, save }: {
  settings: BulletinTypeSettings;
  canEdit: boolean;
  busy: boolean;
  save: (build: () => BulletinTypeSettings, success: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [editing, setEditing] = useState<Choice>();
  const [fieldType, setFieldType] = useState<Choice>();
  const [changes, setChanges] = useState<Draft>(emptyDraft);
  const [feedback, setFeedback] = useState('');
  const list = bulletinStoryChoices(settings);
  const bases = bulletinStoryTypesOf(settings);

  const saveTerm = async (value: Draft, item?: Choice) => {
    const name = value.name.trim();
    const code = normalizeBulletinStoryCode(value.code);
    setFeedback('');
    const result = await save(() => {
      const current = apiService.getSettings();
      const variants = current.bulletinStoryKinds || [];
      let patch: BulletinTypeSettings;
      if (item && item.id === item.base) {
        const codes = { ...current.bulletinStoryCodes };
        if (code) codes[item.base] = code;
        else delete codes[item.base];
        patch = { bulletinStoryLabels: { ...current.bulletinStoryLabels, [item.base]: name }, bulletinStoryCodes: codes };
      } else if (item) {
        patch = { bulletinStoryKinds: variants.map(kind => kind.id === item.id ? { ...kind, name, code: code || undefined } : kind) };
      } else {
        patch = { bulletinStoryKinds: [...variants, { id: newId('bsk'), name, base: value.base, ...(code && { code }) }] };
      }
      const invalid = bulletinTypeSettingsError({ ...current, ...patch }, current);
      if (invalid) { setFeedback(invalid); throw new Error(invalid); }
      return patch;
    }, item ? 'حُفظ المصطلح المحدّث' : 'أُضيف نوع القصة إلى محرر النشرة والقوالب والاستيراد.');
    if (result) {
      if (item) setEditing(undefined);
      else setDraft(emptyDraft);
    } else if (item) setFeedback(current => current || 'تعذّر حفظ مصطلح القصة. أعد المحاولة بعد مراجعة حالة الاتصال.');
  };

  return <div className="space-y-3">
    {canEdit && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void saveTerm(draft); }}>
      <div className="grid items-start gap-3 sm:grid-cols-2">
        <TermFields value={draft} onChange={setDraft} busy={busy} />
        <label className="grid gap-1 text-sm sm:col-span-2">الأساس التشغيلي
          <select className={input} disabled={busy} value={draft.base}
            onChange={event => setDraft({ ...draft, base: event.target.value as StoryType })}>
            {bases.map(kind => <option key={kind.id} value={kind.id}>{kind.name}</option>)}
          </select>
          <span className="text-xs text-slate-600">يحدد الأساس حقول التلقين والفيديو وطريقة حساب المدة.</span>
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={busy || !draft.name.trim()}>
          <Plus size={16} aria-hidden="true" /> إضافة نوع قصة
        </button>
        <SettingsDiscardButton disabled={busy || (!draft.name && !draft.code && draft.base === emptyDraft.base)}
          onDiscard={() => { setDraft(emptyDraft); setFeedback(''); }} label="إلغاء إضافة النوع" />
      </div>
    </form>}
    <ul className="divide-y divide-slate-200 border-y border-slate-200">
      {list.map(item => <li key={item.id} className="flex min-w-0 items-center justify-between gap-3 py-2.5">
        <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-baseline gap-2">
            {item.code && <bdi className="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs font-semibold text-slate-800">{item.code}</bdi>}
            <span className="font-semibold">{item.name}</span>
          </div>
          {item.id !== item.base && <p className="mt-0.5 text-xs text-slate-600">الأساس · {bases.find(base => base.id === item.base)?.name}</p>}
        </div>
        {canEdit && <div className="flex shrink-0 items-center gap-2"><button type="button" disabled={busy} aria-label={'حقول ' + item.name}
          className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold" onClick={() => setFieldType(item)}>الحقول</button>
          <button type="button" disabled={busy} title={'تعديل ' + item.name} aria-label={'تعديل ' + item.name}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-slate-300 text-slate-800 hover:bg-slate-50"
          onClick={() => {
            setFeedback('');
            setEditing(item);
            setChanges({ name: item.name, code: item.code, base: item.base });
          }}><Pencil size={16} aria-hidden="true" /></button></div>}
      </li>)}
    </ul>
    {canEdit && fieldType && <BulletinFieldSettings typeId={fieldType.id} typeName={fieldType.name} initial={settings.bulletinStoryFields?.[fieldType.id] ?? []}
      busy={busy} save={save} onClose={() => setFieldType(undefined)} />}
    {editing && <Modal isOpen title="تعديل مصطلح القصة" maxWidth="md" onClose={() => { if (!busy) setEditing(undefined); }}>
      <form className="grid gap-3" onSubmit={event => { event.preventDefault(); void saveTerm(changes, editing); }}>
        <TermFields value={changes} onChange={setChanges} busy={busy} editing />
        {feedback && <p role="alert" className="text-sm text-rose-800">{feedback}</p>}
        <button type="submit" className={primary} disabled={busy || !changes.name.trim()}>حفظ الاسم</button>
      </form>
    </Modal>}
  </div>;
}

function TermFields({ value, onChange, busy, editing }: {
  value: Draft; onChange: (next: Draft) => void; busy: boolean; editing?: boolean;
}) {
  const id = useId();
  return <>
    <label className="grid min-w-0 gap-1 text-sm">{editing ? 'الاسم الظاهر' : 'اسم نوع القصة'} · الترجمة العربية
      <input required className={input} maxLength={80} disabled={busy} value={value.name}
        onChange={event => onChange({ ...value, name: event.target.value })} />
    </label>
    <label className="grid min-w-0 gap-1 text-sm">الاختصار التحريري (اختياري)
      <input className={input} maxLength={BULLETIN_STORY_CODE_MAX} dir="ltr" spellCheck={false} list={id} disabled={busy}
        placeholder="OOV / SP" value={value.code} onChange={event => onChange({ ...value, code: event.target.value })} />
      <datalist id={id}><option value="OOV" /><option value="SP" /><option value="PKG" /><option value="VO" /></datalist>
    </label>
  </>;
}
