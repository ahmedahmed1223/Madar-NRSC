import { useEffect, useLayoutEffect, useRef } from 'react';

type Change = {
  nonce: string;
  revision: number;
  editSerial: number;
  dirty: boolean;
  enabled: boolean;
};

// Only an explicit first save can create a draft. The parent still verifies
// the frame + nonce + revision and waits for the server before clearing dirty.
export function studioAutosaveKey(change: Change) {
  if (!change.enabled || !change.dirty || change.revision < 1 || change.editSerial < 1) return null;
  return JSON.stringify([change.nonce, change.revision, change.editSerial]);
}

export function useStudioAutosave({ requestSave, ...change }: Change & { requestSave: () => void }) {
  const key = studioAutosaveKey(change);
  const current = useRef({ key, requestSave });
  const attempted = useRef<string | null>(null);
  useLayoutEffect(() => { current.current = { key, requestSave }; }, [key, requestSave]);
  useEffect(() => {
    if (!key || attempted.current === key) return;
    const timer = window.setTimeout(() => {
      if (current.current.key !== key || attempted.current === key) return;
      // A lost acknowledgement or a conflict must not start a retry loop.
      attempted.current = key;
      current.current.requestSave();
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [key]);
}
