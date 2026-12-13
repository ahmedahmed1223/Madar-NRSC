import { useContext, useImperativeHandle, useLayoutEffect, useRef, useState, type ContextType } from 'react';
import { apiService } from '../../services/api';
import { authClient } from '../../services/authClient';
import { dataStore } from '../../services/dataStore';
import { RbacService } from '../../services/rbacService';
import { beginParagraphReview, DraftParagraphReview, reviewedText, type ParagraphReview } from './DraftParagraphReview';
import { DraftTargetContext } from './draftInsertionTarget';

interface Props {
  screen: 'tasks' | 'personal-tasks' | 'work-log' | 'roster' | 'my-roster' | 'episode-workspace' | 'bulletins';
  fieldId: string;
  label: string;
  subtitle?: string;
  value: string;
  maxLength: number;
  canEdit?: () => boolean;
  onChange: (text: string) => void;
}

type Context = NonNullable<ContextType<typeof DraftTargetContext>>;

export function DraftTextInsertion(props: Props) {
  const context = useContext(DraftTargetContext);
  if (context?.screen !== props.screen) return null;
  return <ActiveField key={context.scope} {...props} context={context} />;
}

function ActiveField({ context, fieldId, label, subtitle, screen, maxLength, value, canEdit, onChange }: Props & { context: Context }) {
  const { scope, user, target, select } = context;
  const editor = useRef<{ preview: (text: string) => boolean }>(null);
  const [review, setReview] = useState<ParagraphReview | null>(null);
  const [stale, setStale] = useState(false);
  const [undo, setUndo] = useState<{ before: string; after: string } | null>(null);
  const multiple = screen === 'work-log';
  const selected = target === editor;

  // Each mounted form owns its handle. Unmounting a row must never retarget its review to a sibling.
  useLayoutEffect(() => {
    if (!multiple) select(editor);
    return () => select(current => current === editor ? null : current);
  }, [multiple, select]);
  useLayoutEffect(() => {
    if (undo && undo.after !== value) setUndo(null);
    if (review && value !== review.original) setStale(true);
  }, [undo, value, review]);

  function currentField() {
    if (authClient.getSession()?.user.id !== user.id) return null;
    const actor = apiService.getCurrentUser();
    if (actor.id !== user.id || actor.stationId !== user.stationId || actor.departmentId !== user.departmentId ||
        dataStore.workspaceEntryScope(actor.id) !== scope || dataStore.moduleAvailability(actor.id, 'aiWorkspace') !== true ||
        !RbacService.canOpenScreen(actor, screen) || canEdit?.() === false) return null;
    const field = document.getElementById(fieldId);
    return (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) &&
      !field.readOnly && !field.matches(':disabled') && field.getClientRects().length &&
      field.value === value.replace(/\r\n?/g, '\n') ? field : null;
  }

  useImperativeHandle(editor, () => ({
    preview(text) {
      if (!selected || review) return false;
      const field = currentField();
      const next = field && beginParagraphReview(field, value, text);
      if (!next) return false;
      setStale(false);
      setReview(next);
      return true;
    },
  }));

  const close = () => {
    const field = document.getElementById(fieldId);
    setReview(null);
    requestAnimationFrame(() => { if (field?.isConnected) field.focus(); });
  };
  const valid = () => selected && !stale && review?.original === value && !!currentField();
  const apply = () => {
    if (!review || !valid()) { setStale(true); return; }
    const after = reviewedText(review);
    if (after === value || after.length > maxLength) return;
    setUndo({ before: value, after });
    onChange(after);
    close();
  };

  return <div className="flex flex-wrap items-center gap-2 text-xs leading-5 text-slate-600">
    {multiple && <button type="button" aria-pressed={selected} aria-label={'اختيار ' + label + ' للمساعد'}
      className="min-h-11 rounded-lg px-2 font-semibold text-blue-800 hover:bg-blue-50 aria-pressed:bg-blue-50"
      onClick={() => select(selected ? null : editor)}>{selected ? 'الحقل المحدد للمساعد' : 'اختيار الحقل للمساعد'}</button>}
    {selected && <span>من مساعد مدار اختر «استخدام الرد في المحرر» لمراجعة الفقرات هنا.</span>}
    {undo && undo.after === value && <button type="button" className="min-h-11 rounded-lg px-2 font-semibold text-blue-800 underline"
      onClick={() => {
        const field = currentField();
        if (!field || undo.after !== value) return;
        setUndo(null);
        onChange(undo.before);
        field.focus();
      }}>تراجع عن إدراج المساعد</button>}
    {review && <DraftParagraphReview title={'مراجعة ' + label} subtitle={subtitle} label={label}
      review={review} setReview={setReview} blocked={!valid()} maxLength={maxLength} apply={apply} close={close}
      instructions="اختر الفقرات وراجع النص. يقتصر الإدراج على مسودتك حتى تحفظها بنفسك."
      staleMessage="تغيّر الحقل أو صلاحية التحرير. أغلق المراجعة وتحقق من المسودة قبل إعادة المحاولة." />}
  </div>;
}
