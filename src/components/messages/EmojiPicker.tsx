import { SmilePlus, X } from 'lucide-react';
import { useImperativeHandle, useRef, useState, type Ref, type RefObject } from 'react';
import { dataStore } from '../../services/dataStore';
import { sharedTerminalEnabled } from '../../services/sharedTerminal';
import { MAX_MESSAGE_CHARS } from '../../shared/chat';
import { matchesQuery } from '../../shared/search';

const groups = {
  'وجوه': { '😊': 'ابتسامة', '😂': 'ضحك', '🙂': 'سعيد', '🤔': 'تفكير', '😮': 'دهشة', '😢': 'حزن' },
  'تفاعل': { '👍': 'موافق', '👏': 'تصفيق', '🙏': 'شكر', '❤️': 'قلب', '👋': 'تحية', '🤝': 'اتفاق' },
  'العمل': { '📹': 'كاميرا فيديو', '📷': 'كاميرا تصوير', '🎙️': 'ميكروفون', '📰': 'أخبار', '📍': 'موقع', '📎': 'مرفق',
    '✅': 'تم', '⏰': 'موعد', '⚠️': 'تنبيه', '📞': 'اتصال', '📝': 'ملاحظة', '📢': 'إعلان' },
};
const symbols = Object.values(groups).flatMap(group => Object.entries(group));
const recentLabel = 'الأخيرة';
const categories = ['الكل', recentLabel, ...Object.keys(groups)];

function readRecent(key: string): string[] {
  if (sharedTerminalEnabled()) return [];
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(saved)) return saved.filter(value => symbols.some(([item]) => value === item)).slice(0, 12);
  } catch { /* The picker works without local storage. */ }
  return [];
}

export function EmojiPicker({ field, userId, onChange, disabled, inline, compactOpener }: {
  compactOpener?: Ref<() => void>;
  field: RefObject<HTMLTextAreaElement | null>; userId: string; onChange: (text: string) => void; disabled?: boolean; inline?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState(categories[0]);
  const [error, setError] = useState(false);
  const key = JSON.stringify(['chat-emoji', dataStore.workspaceDatabase(userId), userId]);
  const [recent, setRecent] = useState<string[]>([]);
  const choices = category === recentLabel
    ? recent.flatMap(symbol => symbols.filter(([item]) => item === symbol))
    : symbols.filter(([item]) => category === categories[0] || Object.hasOwn(groups[category as keyof typeof groups], item));
  const filtered = choices.filter(([item, name]) => matchesQuery(query, name, item));
  const show = () => {
    if (disabled) return;
    setQuery(''); setCategory(categories[0]); setError(false); setRecent(readRecent(key)); setOpen(true);
  };
  useImperativeHandle(compactOpener, () => show);
  const close = () => {
    setOpen(false);
    (trigger.current?.getClientRects().length ? trigger.current : field.current)?.focus();
  };
  const insert = (symbol: string) => {
    const input = field.current;
    if (!input || input.matches(':disabled') || input.readOnly || disabled) return;
    const { selectionStart, selectionEnd, value } = input;
    const next = value.slice(0, selectionStart) + symbol + value.slice(selectionEnd);
    if (next.length > MAX_MESSAGE_CHARS) { setError(true); return; }
    onChange(next);
    setOpen(false);
    try { if (!sharedTerminalEnabled()) localStorage.setItem(key, JSON.stringify([symbol, ...recent.filter(item => item !== symbol)].slice(0, 12))); }
    catch { /* Optional device preference. */ }
    const position = selectionStart + symbol.length;
    requestAnimationFrame(() => {
      if (input === field.current && input.value === next) {
        input.focus();
        input.setSelectionRange(position, position);
      }
    });
  };
  return <>
    <button type="button" ref={trigger} aria-label="إدراج رمز تعبيري" title="إدراج رمز تعبيري" aria-expanded={open}
      className={`grid size-11 shrink-0 place-items-center rounded-lg text-slate-700 hover:bg-slate-50 aria-expanded:bg-blue-50 ${compactOpener ? '@max-[320px]/entry:hidden' : ''}`}
      disabled={disabled} onClick={open ? close : show}><SmilePlus size={18} aria-hidden="true" /></button>
    {open && <div role="group" aria-label="الرموز التعبيرية"
      className={`${inline ? '' : 'absolute bottom-full start-0 z-20 mb-1 shadow-lg'} max-h-[min(18rem,45dvh)] w-full max-w-sm overflow-auto overscroll-contain rounded-xl border border-slate-200 bg-white p-2`}
      onMouseDown={event => {
        // WebKit can move focus to the surrounding thread before a button receives its click.
        if (event.button === 0 && event.target instanceof Element && event.target.closest('button')) event.preventDefault();
      }}
      onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current) setOpen(false); }}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); close(); }
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
      }}>
      <div className="flex items-center gap-1">
        <input autoFocus type="search" aria-label="بحث عن رمز تعبيري" placeholder="بحث عن رمز تعبيري" value={query}
          onChange={event => { setQuery(event.target.value); setCategory(categories[0]); }}
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900" />
        <button type="button" aria-label="إغلاق الرموز" onClick={close} className="grid size-11 place-items-center rounded-lg text-slate-700">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="flex flex-wrap">
        {categories.map(label => <button key={label} type="button" aria-pressed={category === label}
          className="min-h-11 rounded-lg px-2 text-xs font-bold text-slate-700 aria-pressed:bg-blue-50 aria-pressed:text-blue-800"
          onClick={() => { setCategory(label); setQuery(''); }}>{label}</button>)}
      </div>
      {error && <p role="alert" className="text-xs text-amber-800">لا توجد مساحة كافية للرمز. اختصر الرسالة أولًا.</p>}
      {!filtered.length && <p role="status" className="p-2 text-xs text-slate-600">{category === recentLabel ? 'لم تستخدم رموزًا بعد.' : 'لا توجد رموز مطابقة.'}</p>}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(2.75rem,1fr))]">
        {filtered.map(([item, name]) => <button type="button" key={item} aria-label={name} title={name}
          className="min-h-11 rounded-lg text-xl hover:bg-blue-50" onClick={() => insert(item)}>{item}</button>)}
      </div>
    </div>}
  </>;
}
