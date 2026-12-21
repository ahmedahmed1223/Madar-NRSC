import { useEffect, useRef, useState } from 'react';
import { fieldCommands, inspectFieldText, type FieldCommand } from '../../shared/aiFieldCommands';
import { checkEditorialStyleCompliance } from '../../shared/editorialStyleCheck';
import type { StylebookRules } from '../../shared/editorialStylebook';

const button = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const primary = 'min-h-11 rounded-lg bg-blue-700 px-3 text-sm font-bold text-white hover:bg-blue-800 disabled:opacity-50';

export function FieldCommandPicker({ options, active, busy, onChoose }: {
  options: FieldCommand[]; active?: FieldCommand; busy: boolean; onChoose: (command?: FieldCommand) => void;
}) {
  const [query, setQuery] = useState('');
  const matches = query ? options.filter(option => option.startsWith(query.startsWith('/') ? query : '/' + query)) : options;
  const pick = (next?: FieldCommand) => { setQuery(''); onChoose(next); };
  return <div role="group" aria-label="أوامر الحقول" className="space-y-2">
    <input type="text" dir="auto" aria-label="أمر تحرير سريع" placeholder="اكتب / لاختيار أمر سريع" autoComplete="off"
      className={button + ' w-full'} disabled={busy} value={query} onChange={event => setQuery(event.target.value.trim())}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (matches.length === 1) pick(matches[0]);
      }} />
    <div className="flex flex-wrap gap-1">
      {matches.map(command => <button key={command} disabled={busy} type="button" aria-pressed={command === active}
        className={command === active ? primary : button} onClick={() => pick(command)}><bdi dir="ltr">{command}</bdi></button>)}
      {!matches.length && <p role="status" className="text-sm">هذا الأمر غير متاح لهذه المادة.</p>}
      {active && <button type="button" className={button} disabled={busy} onClick={() => pick()}>العودة إلى الأدوات</button>}
    </div>
  </div>;
}

export function FieldResultCard({ command, label, text, previous, stylebook, wpm, disabled, canRegenerate, apply, copy, regenerate }: {
  command: FieldCommand; label?: string; text: string; previous: string; stylebook?: StylebookRules; wpm?: number;
  disabled: boolean; canRegenerate: boolean; apply: (value: string) => void; copy: (value: string) => void; regenerate: () => void;
}) {
  const [draft, setDraft] = useState(text);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const target = label ?? fieldCommands[command].label;
  const { value, characters, words, seconds, error } = inspectFieldText(command, draft, wpm);
  const report = stylebook && checkEditorialStyleCompliance(value, stylebook);
  const blocked = disabled || !!error || value === previous.trim();
  return <section aria-label={'مقترح ' + target} className="min-w-0 space-y-2 rounded-xl border border-slate-200 p-3 text-sm [overflow-wrap:anywhere]">
    <h3 className="font-bold text-blue-800">يُطبَّق على {target}</h3>
    {editing ? <textarea dir="auto" rows={4} aria-label={'تعديل مقترح ' + target} className="w-full rounded-lg border border-slate-300 bg-white p-2"
      value={draft} onChange={event => setDraft(event.target.value)} /> : <p dir="auto" className="whitespace-pre-wrap leading-relaxed">{draft}</p>}
    <p className="text-xs text-slate-700">{characters} حرف · {words} كلمة · زمن القراءة {seconds} ثانية</p>
    {!!report?.count && <p role="status" className="text-amber-800">تنبيهات دليل الأسلوب {report.violations.slice(0, 3).map(v => v.term).join('، ')}</p>}
    {error && <p role="status" className="text-amber-800">{error}</p>}
    {value && value === previous.trim() && <p role="status">هذا النص موجود في الحقل.</p>}
    {confirm && !disabled ? <div role="group" aria-label="تأكيد استبدال النص" className="space-y-2">
      <p>هل تريد استبدال النص الحالي في {target}؟ يمكنك التراجع قبل الحفظ.</p>
      <p dir="auto" className="max-h-28 overflow-y-auto whitespace-pre-wrap rounded bg-slate-50 p-2">{previous}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} onClick={() => setConfirm(false)}>إلغاء</button>
        <button type="button" className={primary} disabled={blocked} onClick={() => apply(value)}>تأكيد الاستبدال</button>
      </div>
    </div> : <div className="flex flex-wrap gap-2">
      <button type="button" className={primary} disabled={blocked} onClick={() => previous.trim() ? setConfirm(true) : apply(value)}>اعتماد في الحقل</button>
      <button type="button" className={button} onClick={() => setEditing(!editing)}>{editing ? 'عرض المقترح' : 'تعديل'}</button>
      <button type="button" className={button} disabled={!value} onClick={() => copy(value)}>نسخ</button>
      <button type="button" className={button} disabled={!canRegenerate} onClick={regenerate}>إعادة التوليد</button>
    </div>}
  </section>;
}

/** Ctrl+Z is scoped to the focused notice. Native undo stays available in every editable control. */
export function FieldUndo({ undo }: { undo: () => void }) {
  const control = useRef<HTMLButtonElement>(null);
  useEffect(() => { control.current?.focus(); }, []);
  return <div role="status" className="flex flex-wrap items-center gap-2 text-sm font-semibold text-blue-800">
    تغيّر الحقل محليًا. راجع النص واحفظ يدويًا.
    <button ref={control} type="button" className={button} aria-keyshortcuts="Control+Z Meta+Z" onClick={undo}
      onKeyDown={event => {
        if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && (event.code === 'KeyZ' || event.key === 'z')) {
          event.preventDefault();
          undo();
        }
      }}>تراجع <bdi dir="ltr">Ctrl+Z</bdi></button>
  </div>;
}
