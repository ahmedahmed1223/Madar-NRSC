import { useEffect, useRef, useState } from 'react';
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
  fieldsRef.current = () => fields;
  const isDirty = serializedFields !== baseline.current;
  const renderBaseline = baseline.current;
  const persistRef = useRef<() => void>(() => {});

  persistRef.current = () => {
    // A callback from before the server story loaded must not persist its blank form as a draft.
    if (!baseline.current || baseline.current !== renderBaseline || !isDirty || !canPersist) return;
    try {
      const savedAt = new Date();
      localStorage.setItem(draftKey, JSON.stringify({ ...fields, savedAt: savedAt.toISOString(), baseUpdatedAt }));
      setDraftStorageFailed(false);
      setDraftSavedMinute(Math.floor(savedAt.getTime() / 60_000));
    } catch {
      setDraftStorageFailed(true);
    }
  };

  useUnsavedChangesGuard(isDirty, { onBeforeUnload: () => persistRef.current() });
  useEffect(() => {
    const timer = window.setTimeout(() => persistRef.current(), 400);
    return () => window.clearTimeout(timer);
  }, [serializedFields, draftKey, baseUpdatedAt, canPersist]);

  const clearDraft = () => {
    try { localStorage.removeItem(draftKey); } catch { /* storage may be unavailable */ }
  };

  return { isDirty, draftSavedMinute, draftStorageFailed, clearDraft, persistNow: () => persistRef.current(), fieldsRef };
}
