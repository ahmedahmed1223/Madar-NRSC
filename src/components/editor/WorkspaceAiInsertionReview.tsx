import { useMemo, useState } from 'react';
import { Modal } from '../common/Modal';
import { AiEditComparison } from './AiEditComparison';

export type WorkspaceAiInsertionTarget = 'content' | 'summary';
export type WorkspaceAiInsertionOriginal = { summary: string; content: string };

const MAX_INSERTION_CHARS = 24_000;
const MAX_PARAGRAPHS = 20;

export function workspaceAiInsertionParagraphs(text: string): string[] | null {
  const value = text.replace(/\r\n?/g, '\n').trim();
  if (!value || value.length > MAX_INSERTION_CHARS) return null;
  const paragraphs = value.split(/\n\s*\n+/).map(part => part.trim()).filter(Boolean);
  return paragraphs.length > 0 && paragraphs.length <= MAX_PARAGRAPHS ? paragraphs : null;
}

function escapeText(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
}

export function workspaceAiInsertionValue(target: WorkspaceAiInsertionTarget, current: string, paragraphs: readonly string[]) {
  if (target === 'summary') return [current.trim(), ...paragraphs].filter(Boolean).join('\n\n');
  const addition = paragraphs.map(paragraph => `<p>${escapeText(paragraph)}</p>`).join('');
  return current.trim() ? `${current}<p><br></p>${addition}` : addition;
}

export function WorkspaceAiInsertionReview({ isOpen, original, text, canApply, onClose, onApply }: {
  isOpen: boolean;
  original: WorkspaceAiInsertionOriginal;
  text: string;
  canApply: () => boolean;
  onClose: () => void;
  onApply: (target: WorkspaceAiInsertionTarget, expected: WorkspaceAiInsertionOriginal, value: string) => boolean;
}) {
  const paragraphs = useMemo(() => workspaceAiInsertionParagraphs(text) ?? [], [text]);
  const [target, setTarget] = useState<WorkspaceAiInsertionTarget>('content');
  const [selected, setSelected] = useState<Set<number>>(() => new Set(paragraphs.map((_, index) => index)));
  const [notice, setNotice] = useState('');
  if (!isOpen) return null;
  const picked = paragraphs.flatMap((paragraph, index) => selected.has(index) ? [paragraph] : []);
  const currentValue = target === 'content' ? original.content : original.summary;
  const patchValue = workspaceAiInsertionValue(target, currentValue, picked);
  const before = target === 'content' ? { content: original.content } : { summary: original.summary };
  const patch = target === 'content' ? { content: patchValue } : { summary: patchValue };
  const available = canApply();
  const apply = () => {
    if (!available || !picked.length) { setNotice('انتهت صلاحية التحرير أو لم تُحدد فقرات. أغلق المراجعة وافتحها مجددًا بعد التحقق.'); return; }
    if (!onApply(target, original, patchValue)) { setNotice('تغيّر نص المسودة أو قفل التحرير. لم يُدرج المقترح؛ أعد فتح المراجعة.'); return; }
    setNotice('أُدرجت الفقرات المحددة في المسودة غير المحفوظة. احفظها يدويًا عند اكتمال المراجعة.');
    onClose();
  };

  return <Modal isOpen={isOpen} onClose={onClose} title="مراجعة إدراج المقترح" maxWidth="2xl">
    <div className="space-y-4">
      <p className="text-sm leading-6 text-slate-700">اختر الفقرات والموضع. سيضاف النص إلى المسودة الحالية بعد التأكيد، دون حفظ أو إرسال أو نشر.</p>
      {!paragraphs.length && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">لا يحتوي المقترح على فقرات قابلة للإدراج ضمن الحد المسموح.</p>}
      {paragraphs.length > 0 && <>
        <fieldset className="space-y-2">
          <legend className="text-sm font-bold text-slate-900">الفقرات المقترحة</legend>
          {paragraphs.map((paragraph, index) => <label key={index} className="flex min-h-11 items-start gap-2 rounded-lg border border-slate-200 p-3 text-sm leading-6">
            <input type="checkbox" className="mt-1 size-5 shrink-0 accent-blue-700" aria-label={`اختيار الفقرة ${index + 1}`}
              checked={selected.has(index)} onChange={event => {
                setSelected(current => { const next = new Set(current); if (event.target.checked) next.add(index); else next.delete(index); return next; });
                setNotice('');
              }} />
            <span className="whitespace-pre-wrap">{paragraph}</span>
          </label>)}
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-bold text-slate-900">موضع الإضافة</legend>
          <label className="flex min-h-11 items-center gap-2"><input type="radio" name="workspace-ai-insertion-target" checked={target === 'content'} onChange={() => { setTarget('content'); setNotice(''); }} /> متن الخبر</label>
          <label className="flex min-h-11 items-center gap-2"><input type="radio" name="workspace-ai-insertion-target" checked={target === 'summary'} onChange={() => { setTarget('summary'); setNotice(''); }} /> المقدمة / الملخص</label>
        </fieldset>
        <AiEditComparison before={before} patch={patch} />
      </>}
      {!available && <p role="status" className="text-sm text-amber-800">تعذّر التحقق من قفل التحرير أو صلاحية التعديل. لن يُدرج النص حتى تتوفر المراجعة الحالية.</p>}
      {notice && <p role="status" className="text-sm text-slate-700">{notice}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="min-h-11 rounded-lg bg-blue-700 px-4 font-bold text-white disabled:opacity-50"
          disabled={!available || !picked.length || !paragraphs.length} onClick={apply}>إدراج المحدد في المسودة</button>
        <button type="button" className="min-h-11 rounded-lg border border-slate-300 px-4 font-semibold" onClick={onClose}>إلغاء</button>
      </div>
    </div>
  </Modal>;
}
