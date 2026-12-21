import { useImperativeHandle, useState, type Ref } from 'react';
import { Mic } from 'lucide-react';
import { apiService } from '../../services/api';
import { authClient } from '../../services/authClient';
import { dataStore } from '../../services/dataStore';
import { RbacService } from '../../services/rbacService';
import { isLockActive, lockIdFor } from '../../shared/collections';
import { plainText } from '../../shared/bulletins';
import { AiNewsCoPilotModal } from '../editor/AiNewsCoPilotModal';
import { FieldTool } from '../editor/FieldTool';
import { ProofreadButton, StripDiacriticsButton } from '../editor/WritingAids';
import type { Episode, User } from '../../types';
import { beginParagraphReview, DraftParagraphReview, reviewedText, type ParagraphReview } from '../editor/DraftParagraphReview';

export { reviewedText as reviewedScript };

export interface EpisodeScriptEditor {
  previewAiInsertion: (episodeId: string, text: string) => boolean;
}

type Review = ParagraphReview & { version: number };
const input = () => document.getElementById('intro-script-textarea');

interface ScriptContext {
  episode: Episode;
  user: User;
  entryIsCurrent: () => boolean;
  editable: boolean;
  script: string;
  savedScript: string;
  onChange: (text: string) => void;
  onAiChange?: (text: string) => void;
}

function scriptVersion({ user, episode, editable, entryIsCurrent, savedScript }: ScriptContext, source: 'workspace' | 'programmes') {
  const actor = authClient.getSession()?.user;
  if (!editable || !entryIsCurrent() || !actor || actor.id !== user.id ||
      actor.stationId !== user.stationId || actor.departmentId !== user.departmentId ||
      !RbacService.hasPermission(actor, 'episodes.edit')) return null;
  if (source === 'workspace' ? dataStore.moduleAvailability(user.id, 'aiWorkspace') !== true
      : !RbacService.canOpenScreen(actor, 'programmes-preparation')) return null;
  const row = dataStore.confirmedRow('episodes', episode.id);
  if (!row?.d || row.d.deletedAt || (row.d.introScript ?? '') !== savedScript) return null;
  const lock = apiService.getEditLocks().find(item => item.id === lockIdFor('episodes', episode.id));
  return lock?.userId === user.id && isLockActive(lock) ? row.v : null;
}

export function EpisodeScriptTools(context: ScriptContext) {
  const [open, setOpen] = useState(false);
  const { script, episode, onChange } = context;
  const revision = () => {
    const version = scriptVersion(context, 'programmes');
    return version == null ? null : JSON.stringify([episode.id, version, script]);
  };
  const canPolish = RbacService.canOpenScreen(context.user, 'programmes-preparation');
  return <>
    <ProofreadButton value={script} fieldLabel="مقدمة الحلقة" onFix={onChange} />
    <StripDiacriticsButton value={script} fieldLabel="مقدمة الحلقة" disabled={!context.editable} onStrip={onChange} />
    {canPolish && <FieldTool icon={Mic} label="تهيئة مقدمة الحلقة للتلقين" disabled={!script.trim() || !context.editable}
      onClick={() => setOpen(true)} />}
    {open && canPolish && <AiNewsCoPilotModal isOpen workspace="programmes" scriptOnly initialMode="PROMPTER_POLISH"
      currentTitle={episode.title} currentContent={script.split('\n').map(line =>
        '<p>' + line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</p>').join('')}
      getEditorRevision={revision} onClose={() => setOpen(false)} onApplyChanges={patch => {
        if (!revision() || !patch.content) return;
        const next = plainText(patch.content);
        if (next && next !== script) (context.onAiChange ?? onChange)(next);
      }} />}
  </>;
}

export function EpisodeScriptInsertion(context: ScriptContext & { editor: Ref<EpisodeScriptEditor> }) {
  const { editor, episode, editable, script, onChange } = context;
  const [review, setReview] = useState<Review | null>(null);
  const [stale, setStale] = useState(false);

  const currentVersion = () => scriptVersion(context, 'workspace');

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
