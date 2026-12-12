import { Modal } from '../common/Modal';
import { workspaceAiInsertionParagraphs } from './WorkspaceAiInsertionReview';

export type DraftField = HTMLInputElement | HTMLTextAreaElement;

export interface ParagraphReview {
  singleLine?: boolean;
  original: string;
  start: number;
  end: number;
  paragraphs: string[];
  chosen: boolean[];
  replace: boolean;
}

// Preserve the exact surrounding draft, including line breaks.
export function reviewedText({ original, start, end, paragraphs, chosen, replace, singleLine }: ParagraphReview) {
  const separator = singleLine ? ' ' : '\n\n';
  const addition = paragraphs.filter((_, index) => chosen[index])
    .map(paragraph => singleLine ? paragraph.replace(/\n+/g, ' ') : paragraph).join(separator);
  if (!addition) return original;
  if (replace) {
    if (!(start >= 0 && start < end && end <= original.length)) return original;
    return original.slice(0, start) + addition + original.slice(end);
  }
  return original + (original.trim() ? separator : '') + addition;
}

export function beginParagraphReview(field: DraftField, original: string, text: string, selectAll = false): ParagraphReview | null {
  const paragraphs = workspaceAiInsertionParagraphs(text);
  const singleLine = field instanceof HTMLInputElement;
  if (!paragraphs || field.readOnly || field.matches(':disabled') || field.selectionStart == null ||
      field.selectionEnd == null || field.value !== original.replace(/\r\n?/g, '\n')) return null;
  // Textarea offsets refer to normalized LF text. Convert both ends back to the stored draft.
  const offset = (index: number) => {
    let position = 0;
    for (let i = 0; i < index; i++) position += original.startsWith('\r\n', position) ? 2 : 1;
    return position;
  };
  return { original, singleLine, start: offset(field.selectionStart), end: offset(field.selectionEnd),
    paragraphs, chosen: paragraphs.map(() => selectAll), replace: false };
}

const paragraphClass = 'whitespace-pre-wrap break-words text-sm leading-7';
const buttonClass = 'min-h-11 rounded-lg px-4 text-sm font-bold focus-visible:outline-2 focus-visible:outline-blue-600';

export function DraftParagraphReview({ review, setReview, title, subtitle, label, instructions, blocked,
  staleMessage, maxLength, apply, close }: {
  review: ParagraphReview;
  setReview: (next: ParagraphReview) => void;
  title: string;
  subtitle?: string;
  label: string;
  instructions: string;
  blocked: boolean;
  staleMessage: string;
  maxLength?: number;
  apply: () => void;
  close: () => void;
}) {
  const next = reviewedText(review);
  const tooLong = maxLength !== undefined && next.length > maxLength;
  const start = review.replace ? review.start : review.original.length;
  const end = review.replace ? next.length - (review.original.length - review.end) : next.length;
  return <Modal isOpen onClose={close} title={title} subtitle={subtitle}>
    <div className="space-y-4">
      <p className="text-sm text-slate-700">{instructions}</p>
      {blocked ? <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
        {staleMessage}
      </p> : <>
        <fieldset className="space-y-2">
          <legend className="text-sm font-bold text-slate-900">فقرات الرد</legend>
          {review.paragraphs.map((paragraph, index) => <label key={index} className="flex min-h-11 gap-3 rounded-lg border border-slate-200 p-3">
            <input type="checkbox" aria-label={`اختيار الفقرة ${index + 1}`} className="mt-1 size-5 shrink-0 accent-blue-700"
              checked={review.chosen[index]} onChange={() => setReview({ ...review,
                chosen: review.chosen.map((checked, i) => index === i ? !checked : checked) })} />
            <span className={'min-w-0 ' + paragraphClass}>{paragraph}</span>
          </label>)}
        </fieldset>
        {review.start < review.end ? <fieldset>
          <legend className="text-sm font-bold text-slate-900">موضع الإدراج</legend>
          <label className="flex min-h-11 items-center gap-2"><input type="radio" checked={!review.replace}
            onChange={() => setReview({ ...review, replace: false })} name="script-insert" />إضافة إلى نهاية {label}</label>
          <label className="flex min-h-11 items-center gap-2"><input type="radio" checked={review.replace}
            onChange={() => setReview({ ...review, replace: true })} name="script-insert" />استبدال النص المحدد</label>
          {review.replace && next !== review.original && <del className={'block rounded-lg bg-rose-50 p-3 text-rose-900 ' + paragraphClass}>
            {review.original.slice(review.start, review.end)}
          </del>}
        </fieldset> : <p className="text-xs text-slate-600">ستُضاف الفقرات إلى نهاية {label}. لاستبدال جزء من النص، حدّده قبل فتح المساعد.</p>}
        <section aria-label={label + ' بعد الإدراج'} className="rounded-lg bg-slate-50 p-3">
          <h4 className="mb-1 text-sm font-bold">{label} بعد الإدراج</h4>
          <p className={paragraphClass}>{next === review.original ? next : <>
            {next.slice(0, start)}<ins className="bg-emerald-100 text-emerald-950 decoration-emerald-600">{next.slice(start, end)}</ins>{next.slice(end)}
          </>}</p>
        </section>
        {tooLong && <p role="alert" className="text-sm text-rose-800">تجاوز النص الحد المسموح وهو {maxLength} حرف. اختر فقرات أقل.</p>}
      </>}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={apply} disabled={blocked || tooLong || next === review.original}
          className={buttonClass + ' bg-blue-700 text-white disabled:opacity-50'}>إدراج في المسودة</button>
        <button type="button" onClick={close} className={buttonClass + ' border border-slate-300 text-slate-800'}>إلغاء</button>
      </div>
    </div>
  </Modal>;
}
