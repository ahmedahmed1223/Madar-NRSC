import { useImperativeHandle, useState, type Ref } from 'react';
import { apiService } from '../../services/api';
import { authClient } from '../../services/authClient';
import { dataStore } from '../../services/dataStore';
import { RbacService } from '../../services/rbacService';
import { isLockActive, lockIdFor } from '../../shared/collections';
import type { Episode, User } from '../../types';
import { Modal } from '../common/Modal';
import { workspaceAiInsertionParagraphs } from '../editor/WorkspaceAiInsertionReview';

export interface EpisodeScriptEditor {
  previewAiInsertion: (episodeId: string, text: string) => boolean;
}

interface Review {
  version: number;
  original: string;
  start: number;
  end: number;
  paragraphs: string[];
  chosen: boolean[];
  replace: boolean;
}

// Preserve the exact surrounding draft, including line breaks needed by the presenter.
export function reviewedScript({ original, start, end, paragraphs, chosen, replace }: Review) {
  const addition = paragraphs.filter((_, index) => chosen[index]).join('\n\n');
  if (!addition) return original;
  if (replace) {
    if (!(start >= 0 && start < end && end <= original.length)) return original;
    return original.slice(0, start) + addition + original.slice(end);
  }
  return original + (original.trim() ? '\n\n' : '') + addition;
}

const input = () => document.getElementById('intro-script-textarea');
const paragraphClass = 'whitespace-pre-wrap break-words text-sm leading-7';
const buttonClass = 'min-h-11 rounded-lg px-4 text-sm font-bold focus-visible:outline-2 focus-visible:outline-blue-600';

export function EpisodeScriptInsertion({ editor, episode, user, entryIsCurrent, editable, script, savedScript, onChange }: {
  editor: Ref<EpisodeScriptEditor>;
  episode: Episode;
  user: User;
  entryIsCurrent: () => boolean;
  editable: boolean;
  script: string;
  savedScript: string;
  onChange: (text: string) => void;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [stale, setStale] = useState(false);

  function currentVersion() {
    const actor = authClient.getSession()?.user;
    if (!editable || !entryIsCurrent() || !actor || actor.id !== user.id ||
        actor.stationId !== user.stationId || actor.departmentId !== user.departmentId ||
        !RbacService.hasPermission(actor, 'episodes.edit') || dataStore.moduleAvailability(user.id, 'aiWorkspace') !== true) return null;
    const row = dataStore.confirmedRow('episodes', episode.id);
    if (!row?.d || row.d.deletedAt || (row.d.introScript ?? '') !== savedScript) return null;
    const lock = apiService.getEditLocks().find(item => item.id === lockIdFor('episodes', episode.id));
    return lock?.userId === user.id && isLockActive(lock) ? row.v : null;
  }

  useImperativeHandle(editor, () => ({
    previewAiInsertion: (episodeId, text) => {
      if (review || episodeId !== episode.id) return false;
      const version = currentVersion();
      const field = input();
      const paragraphs = workspaceAiInsertionParagraphs(text);
      if (!version || !paragraphs || !(field instanceof HTMLTextAreaElement) || field.readOnly ||
          field.value !== script.replace(/\r\n?/g, '\n')) return false;
      // Textarea offsets refer to normalized LF text. Convert both ends back to the stored draft.
      const offset = (index: number) => {
        let position = 0;
        for (let i = 0; i < index; i++) position += script.startsWith('\r\n', position) ? 2 : 1;
        return position;
      };
      setStale(false);
      setReview({ version, original: script, start: offset(field.selectionStart), end: offset(field.selectionEnd),
        paragraphs, chosen: paragraphs.map(() => true), replace: false });
      return true;
    },
  }));

  if (!review) return editable ? <p className="text-xs leading-5 text-slate-600">
    لمراجعة ردّ مساعد مدار هنا، اختر «استخدام الرد في المحرر». يمكنك تحديد جزء من المقدمة أولًا لاستبداله.
  </p> : null;
  const next = reviewedScript(review);
  const valid = () => script === review.original && currentVersion() === review.version;
  const blocked = stale || !valid();
  const close = () => {
    const field = input();
    setReview(null);
    requestAnimationFrame(() => { if (field?.isConnected) field.focus(); });
  };
  const apply = () => {
    if (!valid()) { setStale(true); return; }
    if (blocked || next === script) return;
    onChange(next);
    close();
  };

  return <Modal isOpen onClose={close} title="مراجعة مقدمة الحلقة" subtitle={episode.title}>
    <div className="space-y-4">
      <p className="text-sm text-slate-700">اختر فقرات رد المساعد وراجع نص المقدّم. تبقى التعديلات في مسودتك حتى تحفظ السكريبت.</p>
      {blocked ? <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
        تغيّرت نسخة الحلقة أو صلاحية التحرير. أغلق المراجعة وتحقق من المقدمة والقفل قبل إعادة المحاولة.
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
            onChange={() => setReview({ ...review, replace: false })} name="script-insert" />إضافة إلى نهاية المقدمة</label>
          <label className="flex min-h-11 items-center gap-2"><input type="radio" checked={review.replace}
            onChange={() => setReview({ ...review, replace: true })} name="script-insert" />استبدال النص المحدد</label>
          {review.replace && <del className={'block rounded-lg bg-rose-50 p-3 text-rose-900 ' + paragraphClass}>
            {review.original.slice(review.start, review.end)}
          </del>}
        </fieldset> : <p className="text-xs text-slate-600">ستُضاف الفقرات إلى نهاية المقدمة. لاستبدال جزء منها، حدّده قبل فتح المساعد.</p>}
        <section aria-label="المقدمة بعد الإدراج" className="rounded-lg bg-slate-50 p-3">
          <h4 className="mb-1 text-sm font-bold">المقدمة بعد الإدراج</h4>
          <p className={paragraphClass}>{next}</p>
        </section>
      </>}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={apply} disabled={blocked || next === script}
          className={buttonClass + ' bg-blue-700 text-white disabled:opacity-50'}>إدراج في المسودة</button>
        <button type="button" onClick={close} className={buttonClass + ' border border-slate-300 text-slate-800'}>إلغاء</button>
      </div>
    </div>
  </Modal>;
}
