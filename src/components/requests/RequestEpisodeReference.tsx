import { useEffect, useRef, useState } from 'react';
import { Link2 } from 'lucide-react';
import { ENTITY_ID_PATTERN } from '../../shared/collections';
import { dataStore } from '../../services/dataStore';

const unavailable = 'الحلقة المرتبطة غير متاحة.';

/** Only an exact, freshly authorized episode may be opened from a request. */
export function RequestEpisodeReference({ userId, episodeId, canOpen, onOpen }: {
  userId: string;
  episodeId?: string;
  canOpen: boolean;
  onOpen: (id: string) => void;
}) {
  const pending = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<'ready' | 'loading' | 'unavailable'>('ready');
  useEffect(() => {
    setStatus('ready');
    return () => { pending.current?.abort(); pending.current = null; };
  }, [userId, episodeId, canOpen]);

  if (!canOpen || !episodeId || !ENTITY_ID_PATTERN.test(episodeId) || episodeId === '.' || episodeId === '..') return <span>{unavailable}</span>;

  const open = async () => {
    if (pending.current) return;
    const workspace = dataStore.workspaceDatabase(userId);
    const request = new AbortController();
    pending.current = request;
    setStatus('loading');
    try {
      const authorized = workspace && await dataStore.loadScopedRequestEpisode(userId, episodeId, request.signal);
      if (request.signal.aborted || pending.current !== request) return;
      if (!authorized || dataStore.workspaceDatabase(userId) !== workspace) {
        setStatus('unavailable');
        return;
      }
      setStatus('ready');
      onOpen(episodeId);
    } catch {
      if (!request.signal.aborted && pending.current === request) setStatus('unavailable');
    } finally {
      if (pending.current === request) pending.current = null;
    }
  };

  return <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-2">
    <button type="button" aria-busy={status === 'loading'} onClick={() => void open()}
      className="inline-flex min-h-11 items-center gap-1 rounded-md px-1 text-start font-semibold text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-blue-700">
      <Link2 className="h-3 w-3 shrink-0" aria-hidden="true" />فتح الحلقة المرتبطة
    </button>
    {status === 'loading' && <span role="status">جارٍ التحقق…</span>}
    {status === 'unavailable' && <span role="status">{unavailable}</span>}
  </span>;
}
