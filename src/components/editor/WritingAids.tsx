import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Eraser, SpellCheck, Wand2, X } from 'lucide-react';
import { applyFixes, ProofIssue, proofread, proofreadHtml } from '../../shared/proofread';
import { Modal } from '../common/Modal';
import { FieldTool } from './FieldTool';
import { completionsFor, newsroomGlossary } from '../../services/glossary';

const KIND_TONE: Record<ProofIssue['kind'], string> = {
  spelling: 'bg-rose-50 text-rose-700 border-rose-200',
  repeat: 'bg-amber-50 text-amber-800 border-amber-200',
  spacing: 'bg-slate-100 text-slate-600 border-slate-200',
  punctuation: 'bg-blue-50 text-blue-700 border-blue-200',
};
const KIND_NAME: Record<ProofIssue['kind'], string> = { spelling: 'إملاء', repeat: 'تكرار', spacing: 'مسافات', punctuation: 'ترقيم' };

/** A proofreading finding offered to a reviewer as a review note (quote + note). */
export interface ProofSuggestion {
  issue: ProofIssue;
  /** A few whole words of the text around the slip, to quote in the note. */
  excerpt: string;
  /** Ready-made note text: what is wrong and the suggested form. */
  note: string;
}

/** Whole words around [start, end) of `source` (tags already blanked out). */
export function excerptAround(raw: string, start: number, end: number, pad = 24): string {
  const source = raw.replace(/\u0001/g, ' ');
  const from = Math.max(0, start - pad);
  const to = Math.min(source.length, end + pad);
  let text = source.slice(from, to);
  // Drop the cut words at both edges so the quote is made of whole words.
  if (from > 0 && !/\s/.test(source[from - 1] || ' ')) text = text.replace(/^\S*\s+/, '');
  if (to < source.length && !/\s/.test(source[to] || ' ')) text = text.replace(/\s+\S*$/, '');
  return text.replace(/\s+/g, ' ').trim();
}

export const suggestionNote = (i: ProofIssue) => `${KIND_NAME[i.kind]}: ${i.message}${i.suggestion && i.suggestion !== i.original ? ` — المقترح: «${i.suggestion.trim() || 'حذف'}»` : ''}`;

const ARABIC_DIACRITIC_RE = /[\u064B-\u065F\u0670]/;
const ARABIC_DIACRITICS_GLOBAL_RE = /[\u064B-\u065F\u0670]/g;

/** Checks whether text (plain or HTML) currently contains Arabic diacritic marks outside HTML tags. */
export function hasArabicDiacritics(text: string, html?: boolean): boolean {
  if (!text) return false;
  if (!html) return ARABIC_DIACRITIC_RE.test(text);
  return text.split(/(<[^>]+>)/g).some((part, index) => index % 2 === 0 && ARABIC_DIACRITIC_RE.test(part));
}

/** Strips Arabic harakat/tashkeel marks only, keeping letters, hamzas, punctuation, tatweel, and HTML tags intact. */
export function stripArabicDiacritics(text: string, html?: boolean): string {
  if (!text) return text;
  if (!html) return text.replace(ARABIC_DIACRITICS_GLOBAL_RE, '');
  return text
    .split(/(<[^>]+>)/g)
    .map((part, index) => (index % 2 === 0 ? part.replace(ARABIC_DIACRITICS_GLOBAL_RE, '') : part))
    .join('');
}

/**
 * «إزالة التشكيل»: strips Arabic diacritics locally with an inline one-click undo button.
 */
export const StripDiacriticsButton: React.FC<{
  value: string;
  html?: boolean;
  fieldLabel?: string;
  onStrip: (next: string) => void;
  disabled?: boolean;
}> = ({ value, html, fieldLabel, onStrip, disabled }) => {
  const [undo, setUndo] = useState<{ before: string; after: string } | null>(null);
  const activeDiacritics = hasArabicDiacritics(value, html);
  const canUndo = !!undo && value === undo.after && !disabled;

  return (
    <span className="inline-flex items-center gap-1">
      <FieldTool
        icon={Eraser}
        dialog={false}
        disabled={disabled || !activeDiacritics}
        label={`إزالة التشكيل${fieldLabel ? ' ' + fieldLabel : ''}`}
        tooltip={fieldLabel ? `إزالة التشكيل محليًا · ${fieldLabel}` : 'إزالة التشكيل محليًا'}
        onClick={() => {
          const next = stripArabicDiacritics(value, html);
          if (next === value) return;
          setUndo({ before: value, after: next });
          onStrip(next);
        }}
      />
      {canUndo && (
        <button
          type="button"
          onClick={() => {
            onStrip(undo.before);
            setUndo(null);
          }}
          className="min-h-11 sm:min-h-9 rounded-lg px-2 text-xs font-semibold text-blue-800 underline hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          تراجع عن إزالة التشكيل
        </button>
      )}
    </span>
  );
};

/**
 * «تدقيق لغوي»: lists spelling, repetition, spacing and punctuation slips with one-click fixes.
 * Works on plain text (scripts) or HTML (story bodies, tags untouched).
 */
export const ProofreadButton: React.FC<{
  value: string;
  fieldLabel?: string;
  html?: boolean;
  /** Applies fixes (editable text). Without it the list only suggests. */
  onFix?: (next: string) => void;
  /** Read-only reviewers: turns a finding into a review note. */
  onSuggest?: (suggestion: ProofSuggestion) => void;
  disabled?: boolean;
}> = ({ value, fieldLabel, html, onFix, onSuggest, disabled }) => {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<ProofIssue['kind'] | 'all'>('all');
  const [ignored, setIgnored] = useState<Set<string>>(new Set());
  const result = useMemo(() => {
    if (html) return proofreadHtml(value);
    const issues = proofread(value);
    return { issues, source: value, fixAll: (fixes = issues) => applyFixes(value, fixes), fixOne: (i: ProofIssue) => applyFixes(value, [i]) };
  }, [value, html]);
  const key = (i: ProofIssue) => `${i.start}:${i.original}`;
  const issues = result.issues.filter((i) => !ignored.has(key(i)));
  const visibleIssues = kind === 'all' ? issues : issues.filter((issue) => issue.kind === kind);
  const { source } = result;

  return (
    <span className="inline-flex">
      <FieldTool icon={SpellCheck} disabled={disabled} onClick={() => setOpen(true)} count={issues.length}
        label={`تدقيق${fieldLabel ? ' ' + fieldLabel : ''}${issues.length ? ' (' + issues.length + ')' : ''}`}
        tooltip={fieldLabel ? 'تدقيق محلي · ' + fieldLabel : 'تدقيق لغوي محلي'} />
      {open && createPortal(
        <Modal isOpen onClose={() => setOpen(false)} title="التدقيق اللغوي" maxWidth="md">
          <div dir="rtl" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex flex-1 items-center gap-2 text-xs font-semibold text-slate-700">
                نوع التدقيق
                <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="min-h-11 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-slate-900">
                  <option value="all">كل الأنواع</option>
                  {Object.entries(KIND_NAME).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                </select>
              </label>
              {ignored.size > 0 && <button type="button" className="min-h-11 rounded-lg px-2 text-xs text-blue-800 underline" onClick={() => setIgnored(new Set())}>إظهار المتجاهلة</button>}
            </div>
            {visibleIssues.length === 0 ? (
              <p className="text-xs text-emerald-700 font-bold flex items-center gap-1">
                <Check className="w-4 h-4" /> {issues.length ? 'لا اقتراحات في هذا النوع' : ignored.size ? 'تم تجاهل الاقتراحات' : 'لا اقتراحات تدقيق للنص'}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {visibleIssues.map((i) => (
                  <li key={key(i)} className="p-2 rounded-xl border border-slate-100 text-xs space-y-1">
                    <div className="flex items-center gap-1.5">
                      <span className={`px-1.5 py-0.5 rounded border text-2xs font-bold ${KIND_TONE[i.kind]}`}>{KIND_NAME[i.kind]}</span>
                      <span className="text-slate-700 flex-1">{i.message}</span>
                    </div>
                    <p className="text-2xs text-slate-500 truncate">…{source.slice(Math.max(0, i.start - 25), i.end + 25).replace(/\u0001/g, ' ')}…</p>
                    <div className="flex gap-1.5">
                      {onFix && (
                        <button type="button" onClick={() => onFix(result.fixOne(i))} className="min-h-11 sm:min-h-7 px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-2xs font-bold">
                          إصلاح
                        </button>
                      )}
                      {onSuggest && (
                        <button
                          type="button"
                          onClick={() => {
                            onSuggest({ issue: i, excerpt: excerptAround(source, i.start, i.end) || i.original.trim(), note: suggestionNote(i) });
                            setOpen(false);
                          }}
                          className="min-h-11 px-2 py-0.5 rounded-md bg-blue-700 text-white text-2xs font-bold"
                        >
                          ملاحظة مراجعة
                        </button>
                      )}
                      <button type="button" onClick={() => setIgnored(new Set([...ignored, key(i)]))} className="min-h-11 px-2 py-0.5 rounded-md border border-slate-200 text-slate-600 text-2xs">
                        تجاهل
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {visibleIssues.length > 0 && onFix && <button
              type="button"
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-emerald-700 px-3 text-sm font-bold text-white hover:bg-emerald-800"
              onClick={() => {
                onFix(result.fixAll(visibleIssues));
                setOpen(false);
              }}
            >
              <Wand2 className="size-4" aria-hidden="true" /> {kind === 'all' ? 'إصلاح الكل' : 'إصلاح المعروض'} ({visibleIssues.length})
            </button>}
            {!onFix && <p className="text-2xs text-slate-600 font-semibold">اقتراحات للمراجعة: النص للقراءة فقط{onSuggest ? '؛ حوّل ما يلزم إلى ملاحظة للكاتب' : ''}.</p>}
            <p className="text-2xs text-slate-500">راجع الاقتراحات في سياق النص. يعتمد مدقق مدار على قواعد شائعة للإملاء والترقيم.</p>
          </div>
        </Modal>,
        document.body,
      )}
    </span>
  );
};

/** The word being typed just before the caret. */
function fragmentBefore(text: string, caret: number): { start: number; word: string } {
  const before = text.slice(0, caret);
  const m = /[^\s،؛؟!.,:;()«»"'\[\]]+$/.exec(before);
  return m ? { start: caret - m[0].length, word: m[0] } : { start: caret, word: '' };
}

/**
 * Autocomplete from the newsroom's own names and terms. Tab (or a click) accepts the first
 * suggestion; Escape hides the list.
 */
export function useAutocomplete(ref: React.RefObject<HTMLTextAreaElement | HTMLInputElement | null>, value: string, setValue: (v: string) => void) {
  const [caret, setCaret] = useState<number | null>(null);
  const [hidden, setHidden] = useState(false);
  const frag = caret === null ? { start: 0, word: '' } : fragmentBefore(value, caret);
  const suggestions = !hidden && frag.word.length >= 2 ? completionsFor(frag.word) : [];

  const track = () => {
    const el = ref.current;
    if (el && document.activeElement === el) setCaret(el.selectionStart ?? null);
  };
  const accept = (term: string) => {
    const el = ref.current;
    if (!el || caret === null) return;
    const next = value.slice(0, frag.start) + term + ' ' + value.slice(caret);
    setValue(next);
    const pos = frag.start + term.length + 1;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
      setCaret(pos);
    });
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!suggestions.length) return;
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      accept(suggestions[0]);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      setHidden(true);
    }
  };
  return {
    suggestions,
    accept,
    bind: {
      onKeyDown,
      onKeyUp: (e: React.KeyboardEvent) => {
        if (e.key !== 'Escape') setHidden(false);
        track();
      },
      onClick: track,
      onBlur: () => setTimeout(() => setCaret(null), 150),
    },
  };
}

export const AutocompleteBar: React.FC<{ suggestions: string[]; onPick: (term: string) => void }> = ({ suggestions, onPick }) =>
  suggestions.length ? (
    <div role="listbox" aria-label="اقتراحات الإكمال" className="flex flex-wrap items-center gap-1 mt-1 text-2xs">
      <span className="text-slate-500">إكمال (Tab):</span>
      {suggestions.map((t, i) => (
        <button
          key={t}
          type="button"
          role="option"
          aria-selected={i === 0}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(t)}
          className={`px-2 py-0.5 rounded-md border ${i === 0 ? 'border-blue-300 bg-blue-50 text-blue-800 font-bold' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
        >
          {t}
        </button>
      ))}
    </div>
  ) : null;

export const DismissButton: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button type="button" onClick={onClick} aria-label="إخفاء" className="p-0.5 text-slate-500">
    <X className="w-3 h-3" />
  </button>
);

/** Browser-native suggestions (a <datalist>) from the newsroom glossary, for short fields. */
export const GlossaryDatalist: React.FC<{ id: string }> = ({ id }) => {
  const terms = useMemo(() => newsroomGlossary().slice(0, 400), []);
  return (
    <datalist id={id}>
      {terms.map((t) => (
        <option key={t} value={t} />
      ))}
    </datalist>
  );
};
