import { useContext, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { RbacService } from '../../services/rbacService';
import { Modal } from '../common/Modal';
import { DraftTargetContext } from '../editor/draftInsertionTarget';
import { workspaceAiInsertionParagraphs } from '../editor/WorkspaceAiInsertionReview';

interface Props {
  title: string;
  script: string;
  revision: () => string | null;
  onChange: (title: string) => void;
}

interface Review {
  revision: string;
  title: string;
  script: string;
  lines: string[];
  proposed: string;
}

// Only the mounted story owns this target. The dock provides text, never a write or a publish command.
export function StoryTitleInsertion({ title, script, revision, onChange }: Props) {
  const context = useContext(DraftTargetContext);
  const select = context?.screen === 'bulletins' ? context.select : undefined;
  const editor = useRef<{ preview: (text: string) => boolean }>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [stale, setStale] = useState(false);

  useLayoutEffect(() => {
    if (!select) return;
    select(editor);
    return () => select(active => active === editor ? null : active);
  }, [select]);

  const currentRevision = () => {
    if (!context || context.target !== editor || context.screen !== 'bulletins') return null;
    const actor = apiService.getCurrentUser();
    if (actor.id !== context.user.id || actor.stationId !== context.user.stationId ||
        dataStore.workspaceEntryScope(actor.id) !== context.scope ||
        dataStore.moduleAvailability(actor.id, 'aiWorkspace') !== true ||
        !RbacService.canOpenScreen(actor, 'bulletins')) return null;
    const field = document.getElementById('story-slug');
    const body = document.getElementById('story-script');
    if (!(field instanceof HTMLInputElement) || field.readOnly || field.matches(':disabled') ||
        !field.getClientRects().length || field.value !== title ||
        (body instanceof HTMLTextAreaElement && body.value !== script.replace(/\r\n?/g, '\n'))) return null;
    return revision();
  };

  useImperativeHandle(editor, () => ({
    preview(text) {
      const version = currentRevision();
      const paragraphs = workspaceAiInsertionParagraphs(text);
      if (!version || review || !paragraphs) return false;
      const lines = paragraphs.flatMap(p => p.split('\n')).map(line => line.trim()).filter(Boolean);
      setReview({ title, script, revision: version, lines, proposed: lines.length === 1 ? lines[0] : '' });
      setStale(false);
      return true;
    },
  }));

  const valid = () => !!review && !stale && review.title === title && review.script === script && review.revision === currentRevision();
  useLayoutEffect(() => {
    if (review && !valid()) setStale(true);
  });
  if (!review) return null;

  const proposal = review.proposed.trim();
  const blocked = !valid();
  const apply = () => {
    if (!valid()) { setStale(true); return; }
    if (!proposal || proposal.length > 200 || proposal === title) return;
    setReview(null);
    onChange(proposal);
  };
  return <Modal isOpen title="مراجعة عنوان القصة" onClose={() => setReview(null)}
    subtitle="التعديل على عنوان المسودة فقط. يبقى نص المذيع كما هو.">
    <div className="grid min-w-0 gap-3 text-sm text-slate-800">
      {blocked ? <p role="alert" className="text-amber-800">تغيّرت القصة أو صلاحية التحرير. أغلق المراجعة وراجع المسودة من جديد.</p> : <>
        <div><span className="font-semibold">العنوان الحالي</span>
          <p className="mt-1 [overflow-wrap:anywhere]">{review.title || 'دون عنوان'}</p>
        </div>
        {review.lines.length > 1 && <label className="grid min-w-0 gap-1 font-semibold">
          اختر سطرًا من الرد
          <select className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2"
            value={review.lines.includes(review.proposed) ? review.proposed : ''}
            onChange={event => setReview({ ...review, proposed: event.target.value })}>
            <option value="">اختر عنوانًا أو اكتب اقتراحك أدناه</option>
            {review.lines.map((line, i) => <option key={i} value={line}>{line}</option>)}
          </select>
        </label>}
        <label className="grid min-w-0 gap-1 font-semibold">العنوان المقترح
          <input value={review.proposed} onChange={event => setReview({ ...review, proposed: event.target.value })}
            onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}
            className="min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-3" />
        </label>
        {proposal.length > 200 && <p role="alert" className="text-rose-800">اختصر العنوان إلى 200 حرف كحد أقصى.</p>}
      </>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={blocked || !proposal || proposal === title || proposal.length > 200}
          onClick={apply} className="min-h-11 rounded-lg bg-blue-700 px-4 font-bold text-white disabled:opacity-50">تطبيق العنوان على المسودة</button>
        <button type="button" onClick={() => setReview(null)} className="min-h-11 rounded-lg px-4 font-semibold hover:bg-slate-100">إلغاء</button>
      </div>
    </div>
  </Modal>;
}
