import React, { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Lock } from 'lucide-react';
import type { Episode, User } from '../../types';
import { FormPage } from '../common/FormPage';
import { reviewStudioSlot } from './reviewStudioSlot';
import { confirmDialog } from '../../services/dialogs';
import { bookingStatusOf, episodeGuestList, guestClashes, guestKey } from '../../shared/episodePlan';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { useFormDraft } from '../../hooks/useFormDraft';
import { useEditLock, type EditLockStatus } from '../../hooks/useNewsEditLock';
import { RbacService } from '../../services/rbacService';
import { matchesShortcutKey } from '../../shared/keyboard';
import { bulletinSlotsAround } from './airSlots';
import { EpisodeDetailsFields } from './EpisodeDetailsFields';
import {
  episodeDetailsBlock,
  episodeDetailsIssue,
  episodeDetailsOf,
  episodeDetailsPatch,
  patchMovesSlot,
  type EpisodeDetailsIssue,
  type EpisodeDetailsValues,
} from './episodeDetails';

interface EpisodeDetailsEditorProps {
  episode: Episode;
  /** Other episodes, to warn about studio clashes when the slot moves. */
  episodes: Episode[];
  currentUser: User;
  onClose: () => void;
  onSaveEpisode: (episode: Partial<Episode>, scopeIsCurrent?: () => boolean) => boolean | Promise<boolean>;
  /**
   * The edit lock the caller already holds (the episode workspace). Without it the form takes
   * the episode's lock itself while it is open, as the workspace does.
   */
  lock?: { status: EditLockStatus; holderName?: string | null };
}

const subscribeWorkspace = (notify: () => void) => dataStore.subscribe(() => notify());

/**
 * «تعديل بيانات الحلقة»: title, numbering, air slot and crew of an existing episode. Mount it
 * only while open; save just the changed fields, with an in-place keyboard shortcut.
 */
export const EpisodeDetailsEditor: React.FC<EpisodeDetailsEditorProps> = (props) => {
  const { currentUser, episode } = props;
  const entry = useSyncExternalStore(subscribeWorkspace, () => dataStore.workspaceEntryScope(currentUser.id), () => null);
  const dbId = dataStore.workspaceDatabase(currentUser.id);
  const mayEdit = RbacService.hasPermission(currentUser, 'episodes.edit');
  const scope = JSON.stringify([entry, episode.id, mayEdit]);
  const openedScope = useRef(scope);
  const scopeChanged = !dbId || openedScope.current !== scope;
  // Close rather than remount the FormPage in place: it owns a browser-history entry,
  // and a new workspace must explicitly open its own record.
  useLayoutEffect(() => {
    if (scopeChanged) props.onClose();
  }, [scopeChanged, props.onClose]);
  // The caller may still hold a row from the previous database while its list refreshes.
  const currentEpisode = dbId && apiService.getEpisodeById(episode.id);
  if (scopeChanged || !entry || !dbId || !currentEpisode) return null;
  // Legacy browser drafts have no database provenance. Leave their bytes untouched;
  // never infer their database from a matching account and episode ID.
  const draftKey = 'episode-details:db:' + JSON.stringify([currentUser.id, dbId, currentEpisode.id]);
  return <ScopedEpisodeDetailsEditor
    {...props}
    episode={currentEpisode}
    entry={entry}
    draftKey={draftKey}
    mayEdit={mayEdit}
  />;
};

type ScopedEditorProps = EpisodeDetailsEditorProps & { entry: string; draftKey: string; mayEdit: boolean };

const ScopedEpisodeDetailsEditor: React.FC<ScopedEditorProps> = ({
  episode, episodes, currentUser, onClose, onSaveEpisode, lock, entry, draftKey, mayEdit,
}) => {
  const entryIsCurrent = useCallback(() => dataStore.workspaceEntryScope(currentUser.id) === entry, [currentUser.id, entry]);
  const ownLock = useEditLock('episodes', episode.id, mayEdit && !lock, entryIsCurrent);
  const lockStatus = lock ? lock.status : ownLock.status;
  const holderName = lock ? lock.holderName : ownLock.holder?.userName;
  const [values, setValues] = useState<EpisodeDetailsValues>(() => episodeDetailsOf(episode));
  const draft = useFormDraft(draftKey, mayEdit, values, setValues);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [issue, setIssue] = useState<EpisodeDetailsIssue | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const focusAfterSave = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (issue) formRef.current?.querySelector<HTMLElement>('#episode-edit-' + issue.field)?.focus();
  }, [issue]);
  useLayoutEffect(() => {
    if (saving || !focusAfterSave.current) return;
    const field = focusAfterSave.current;
    focusAfterSave.current = null;
    if (formRef.current?.contains(field) && document.activeElement === document.body) field.focus();
  }, [saving]);

  const block = episodeDetailsBlock({
    mayEdit,
    lockedByName: lockStatus === 'locked' ? holderName || 'زميل آخر' : null,
    liveLock: apiService.getBroadcastState().liveLock,
    status: episode.status,
  });
  const acquiring = lockStatus === 'acquiring';

  const scopeStillCurrent = () => !!formRef.current && entryIsCurrent();

  const save = async (stayOpen: boolean, focusTarget?: EventTarget | null) => {
    if (savingRef.current || block || acquiring || !scopeStillCurrent()) return;
    setError(null);
    const invalid = episodeDetailsIssue(values);
    setIssue(invalid);
    if (invalid) return;
    const patch = episodeDetailsPatch(episode, values);
    if (!patch) {
      draft.clearDraft();
      if (!stayOpen) onClose();
      return;
    }
    savingRef.current = true;
    if (stayOpen && focusTarget instanceof HTMLElement) focusAfterSave.current = focusTarget;
    setSaving(true);
    try {
      if (patchMovesSlot(patch)) {
        const moved = { ...episode, ...patch, id: episode.id };
        const guests = episodeGuestList(moved).filter(g => bookingStatusOf(g) !== 'DECLINED');
        const shows = guests.length ? apiService.getAirShows() : [];
        const conflicts = guests.flatMap(g => guestClashes(moved, guestKey(g), shows).map(
          other => `${g.guestName || 'ضيف'} · ${other.programName || other.title} · ${other.broadcastDate} · ${other.startTime}`));
        if (conflicts.length && !await confirmDialog(`تعارض في مواعيد الضيوف\n${conflicts.join('\n')}\nهل تريد حفظ الموعد رغم التعارض؟`)) return;
        if (!scopeStillCurrent()) return;
        // Bulletins in the same studio count too, not only other episodes.
        const decision = await reviewStudioSlot(moved, [...episodes, ...bulletinSlotsAround(moved.broadcastDate)], currentUser);
        if (decision === null) return;
        patch.studioOverride = decision;
      }
      if (!scopeStillCurrent()) return;
      const saved = await onSaveEpisode(patch, scopeStillCurrent);
      if (!scopeStillCurrent()) return;
      if (saved) {
        draft.clearDraft();
        if (!stayOpen) onClose();
      } else {
        setError('لم يؤكد الخادم حفظ بيانات الحلقة؛ تعديلاتك باقية في النموذج، أعد المحاولة.');
      }
    } catch (err: any) {
      setError(err?.message || 'تعذر حفظ بيانات الحلقة.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <FormPage
      isOpen
      draft={draft}
      onClose={onClose}
      closeDisabled={saving}
      title="تعديل بيانات الحلقة"
      subtitle={`${episode.programName} — حلقة #${episode.episodeNumber}`}
      maxWidth="2xl"
    >
      <form
        ref={formRef}
        onSubmit={(event) => { event.preventDefault(); void save(false); }}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.shiftKey ||
            !(event.ctrlKey || event.metaKey) || !matchesShortcutKey(event, 's')) return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) void save(true, event.target);
        }}
        className="space-y-4"
        noValidate
      >
        {episode.studioOverride && <p className="break-words rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          تجاوز التعارض · {episode.studioOverride.studioName} · {episode.studioOverride.date} {episode.studioOverride.startTime} · {episode.studioOverride.userName} · {episode.studioOverride.reason}
        </p>}
        {block && (
          <div role="alert" className="flex items-start gap-2 p-3 rounded-lg border border-amber-300 bg-amber-50 text-xs text-amber-900">
            <Lock className="w-4 h-4 shrink-0 mt-0.5" aria-hidden />
            <span>{block} يمكنك الاطلاع على البيانات فقط.</span>
          </div>
        )}
        <EpisodeDetailsFields
          idPrefix="episode-edit"
          values={values}
          onChange={(patch) => {
            const next = { ...values, ...patch };
            if (issue && episodeDetailsIssue(next)?.field !== issue.field) setIssue(null);
            setValues(next);
          }}
          issue={issue}
          disabled={!!block || saving}
        />
        {error && (
          <p role="alert" className="text-xs font-bold text-red-700">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-4 border-t border-slate-100">
          <button
            type="button"
            onClick={() => void draft.close(onClose)}
            disabled={saving}
            className="min-h-11 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-100 rounded-lg"
          >
            إلغاء
          </button>
          {!block && (
            <button
              type="submit"
              aria-keyshortcuts="Control+S Meta+S"
              disabled={saving || acquiring}
              className="min-h-11 px-5 text-xs font-bold bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-60"
            >
              {saving ? 'جارٍ الحفظ على الخادم…' : acquiring ? 'جارٍ حجز الحلقة للتحرير…' : 'حفظ بيانات الحلقة'}
            </button>
          )}
        </div>
      </form>
    </FormPage>
  );
};
