import { workspaceDraftStorage, sharedTerminalEnabled } from '../services/sharedTerminal';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';

interface NewsDraftPersistenceOptions {
  draftKey: string;
  fields: Record<string, unknown>;
  baseline: { current: string };
  baseUpdatedAt?: string;
  canPersist: boolean;
}

/** Owns crash-safe local persistence for the editor's unsaved field snapshot. */
export function useNewsDraftPersistence({ draftKey, fields, baseline, baseUpdatedAt, canPersist }: NewsDraftPersistenceOptions) {
  const [draftSavedMinute, setDraftSavedMinute] = useState<number | null>(null);
  const [draftStorageFailed, setDraftStorageFailed] = useState(false);
  const serializedFields = JSON.stringify(fields);
  const fieldsRef = useRef<() => Record<string, unknown>>(() => fields);
  const isDirty = serializedFields !== baseline.current;
  const renderBaseline = baseline.current;
  const persistRef = useRef<(key: string, report: boolean) => boolean>(() => false);
  const cleared = useRef<{ key: string; snapshot: string } | undefined>(undefined);
  const recovery = useRef<{ key: string; original: Record<string, unknown> } | undefined>(undefined);

  // An editor switching keys during a commit must flush its previous, committed snapshot, not
  // fields from the next route's render. The key effect below cleans up before this one is updated.
  useLayoutEffect(() => {
    fieldsRef.current = () => fields;
    if (cleared.current?.key === draftKey && cleared.current.snapshot !== serializedFields) cleared.current = undefined;
    persistRef.current = (key, report) => {
      // A callback from before the server story loaded must not persist its blank form as a draft.
      if (!isDirty || (cleared.current?.key === key && cleared.current.snapshot === serializedFields)) return true;
      if (key !== draftKey || !baseline.current || baseline.current !== renderBaseline || !canPersist) return false;
      try {
        const savedAt = new Date();
        const originalDraft = recovery.current?.key === key ? recovery.current.original : undefined;
        const created = draftKey.startsWith('nrcs_record_draft:') && !workspaceDraftStorage().getItem(draftKey);
        workspaceDraftStorage().setItem(draftKey, JSON.stringify({ ...fields, savedAt: savedAt.toISOString(), baseUpdatedAt, originalDraft }));
        if (created) window.dispatchEvent(new Event('madar-record-draft'));
        if (report) {
          setDraftStorageFailed(false);
          setDraftSavedMinute(Math.floor(savedAt.getTime() / 60_000));
        }
        return true;
      } catch {
        if (report) setDraftStorageFailed(true);
        return false;
      }
    };
  });

  // In-app navigation (including tab changes and history) does not send beforeunload.
  useLayoutEffect(() => () => { persistRef.current(draftKey, false); }, [draftKey]);
  useUnsavedChangesGuard(isDirty, { onBeforeUnload: () => persistRef.current(draftKey, true) });
  useEffect(() => {
    if (sharedTerminalEnabled()) {
      persistRef.current(draftKey, true);
      return;
    }
    const timer = window.setTimeout(() => persistRef.current(draftKey, true), 400);
    return () => window.clearTimeout(timer);
  }, [serializedFields, draftKey, baseUpdatedAt, canPersist]);

  const clearDraft = (expectedSnapshot?: string) => {
    cleared.current = { key: draftKey, snapshot: expectedSnapshot ?? JSON.stringify(fieldsRef.current()) };
    try {
      if (expectedSnapshot !== undefined) {
        // An old in-flight save must not clear a newer edit written after this editor was left.
        const raw = workspaceDraftStorage().getItem(draftKey);
        if (raw) {
          const { savedAt: _saved, baseUpdatedAt: _base, originalDraft: _original, ...storedFields } = JSON.parse(raw);
          if (JSON.stringify(storedFields) !== expectedSnapshot) return false;
        }
      }
      workspaceDraftStorage().removeItem(draftKey);
      if (draftKey.startsWith('nrcs_record_draft:')) window.dispatchEvent(new Event('madar-record-draft'));
      recovery.current = undefined;
      return true;
    } catch {
      // Storage may be unavailable, or the snapshot may be corrupt; never remove a different draft.
      return false;
    }
  };

  const preserveOriginal = (original: Record<string, unknown>) => {
    recovery.current = { key: draftKey, original };
  };
  return { isDirty, draftSavedMinute, draftStorageFailed, clearDraft, persistNow: () => persistRef.current(draftKey, true), fieldsRef, preserveOriginal };
}
