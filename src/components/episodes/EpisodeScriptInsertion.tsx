import { useImperativeHandle, useState, type Ref } from 'react';
import { apiService } from '../../services/api';
import { authClient } from '../../services/authClient';
import { dataStore } from '../../services/dataStore';
import { RbacService } from '../../services/rbacService';
import { isLockActive, lockIdFor } from '../../shared/collections';
import type { Episode, User } from '../../types';
import { beginParagraphReview, DraftParagraphReview, reviewedText, type ParagraphReview } from '../editor/DraftParagraphReview';

export { reviewedText as reviewedScript };

export interface EpisodeScriptEditor {
  previewAiInsertion: (episodeId: string, text: string) => boolean;
}

type Review = ParagraphReview & { version: number };
const input = () => document.getElementById('intro-script-textarea');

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
      if (!version || !(field instanceof HTMLTextAreaElement)) return false;
      const selection = beginParagraphReview(field, script, text, true);
      if (!selection) return false;
      setStale(false);
      setReview({ ...selection, version });
      return true;
    },
  }));

  if (!review) return editable ? <p className="text-xs leading-5 text-slate-600">
    لمراجعة ردّ مساعد مدار هنا، اختر «استخدام الرد في المحرر». يمكنك تحديد جزء من المقدمة أولًا لاستبداله.
  </p> : null;
  const next = reviewedText(review);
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

  return <DraftParagraphReview review={review} setReview={next => setReview({ ...next, version: review.version })}
    title="مراجعة مقدمة الحلقة" subtitle={episode.title} label="المقدمة"
    instructions="اختر فقرات رد المساعد وراجع نص المقدّم. تبقى التعديلات في مسودتك حتى تحفظ السكريبت."
    staleMessage="تغيّرت نسخة الحلقة أو صلاحية التحرير. أغلق المراجعة وتحقق من المقدمة والقفل قبل إعادة المحاولة."
    blocked={blocked} apply={apply} close={close} />;
}
