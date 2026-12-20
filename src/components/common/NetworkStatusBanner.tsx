import React, { useEffect, useRef, useState } from 'react';
import { WifiOff, Wifi, RefreshCw, CheckCircle2 } from 'lucide-react';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { dataStore } from '../../services/dataStore';
import { canRetrySync, connectionFeedback } from '../../shared/saveFeedback';
import { hasTerminalDrafts, sharedTerminalEnabled } from '../../services/sharedTerminal';

/** How long «تم الإرسال» stays after the queue empties. */
const SENT_MS = 4000;

/**
 * One calm line about the connection. Hidden while everything is sent (it keeps no line on
 * phones), shows what waits on this device while offline, and «تم الإرسال» once it is flushed.
 */
export const NetworkStatusBanner: React.FC = () => {
  const { isOnline: browserOnline } = useOnlineStatus();
  const [serverOnline, setServerOnline] = useState(dataStore.isServerOnline());
  const [pending, setPending] = useState(dataStore.pendingCount());
  const [retryAt, setRetryAt] = useState(dataStore.syncState().retryAt);
  const [stalled, setStalled] = useState(false);
  const shared = sharedTerminalEnabled();
  const rejected = useRef(false);
  const [sent, setSent] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState(false);
  const busy = useRef(false);
  const hadPending = useRef(pending > 0);
  const sentTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!shared) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (!dataStore.pendingCount() && !hasTerminalDrafts()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [shared]);

  useEffect(() => {
    setStalled(false);
    if (!pending) return;
    const timer = setTimeout(() => setStalled(true), 4_000);
    return () => clearTimeout(timer);
  }, [pending]);

  useEffect(() => {
    const off = dataStore.subscribe(evt => {
      if ((evt.type === 'sync-error' && evt.code !== 'RETRY') ||
        (evt.type === 'write-confirmation' && !evt.outcome.ok)) rejected.current = true;
      if (evt.type !== 'sync-status') return;
      setPending(evt.pending);
      setRetryAt(evt.retryAt ?? null);
      setServerOnline(evt.online);
      if (evt.pending > 0) {
        hadPending.current = true;
        setSent(false);
      } else if (hadPending.current && evt.online) {
        hadPending.current = false;
        setSent(!rejected.current);
        rejected.current = false;
        setRetryError(false);
        if (sentTimer.current) clearTimeout(sentTimer.current);
        sentTimer.current = setTimeout(() => setSent(false), SENT_MS);
      }
    });
    return () => {
      off();
      if (sentTimer.current) clearTimeout(sentTimer.current);
    };
  }, []);

  const online = browserOnline && serverOnline;
  const retry = async () => {
    if (busy.current) return;
    busy.current = true;
    setRetrying(true);
    setRetryError(false);
    try {
      await dataStore.flush({ force: true });
      if (dataStore.pendingCount() > 0 && !dataStore.isServerOnline()) setRetryError(true);
    } catch { setRetryError(true); }
    finally { busy.current = false; setRetrying(false); }
  };

  const retryAvailable = canRetrySync(pending, online, retryAt, stalled);
  const idle = online && pending === 0 && !sent && !shared;
  const text = sent && online && pending === 0 ? 'تم الإرسال' : connectionFeedback(browserOnline, serverOnline, pending, shared, retryAvailable);
  const tone = !online ? 'bg-amber-50 text-amber-900 border-amber-200' : sent ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-slate-50 text-slate-700 border-slate-200';
  const Icon = !online ? WifiOff : sent ? CheckCircle2 : Wifi;
  // A brief background save must not move tabs, editor fields or buttons under
  // a pressed pointer. Only the actionable offline banner occupies a full row.
  const position = online && !shared
    ? 'pointer-events-none fixed inset-x-0 mx-auto w-fit max-w-[90vw] bottom-[calc(5rem+env(safe-area-inset-bottom,0px))] md:bottom-4 z-[26] rounded-full shadow-sm border no-print'
    : 'shrink-0 border-b';

  return (
    <div className={idle ? 'sr-only' : `${position} px-3 sm:px-4 text-xs flex items-center gap-2 min-h-8 ${tone}`}>
      <div role="status" aria-live="polite" className="flex items-center gap-2 min-w-0 flex-1">
        {!idle && <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />}
        <span className="py-1 leading-relaxed">{idle ? '' : text}</span>
      </div>
      {retryAvailable && (
        <button type="button" disabled={retrying} onClick={() => void retry()}
          className="pointer-events-auto min-h-11 px-2 flex items-center gap-1 font-semibold rounded disabled:opacity-50 shrink-0"
          title="إرسال التغييرات المعلقة الآن">
          <RefreshCw className={`w-4 h-4 ${retrying ? 'animate-spin' : ''}`} aria-hidden="true" />
          {retrying ? 'جارٍ الإرسال…' : 'أعد المحاولة'}
        </button>
      )}
      {retryError && !idle && <span role="alert" className="sr-only">لم يصل الخادم بعد؛ سنعيد المحاولة تلقائياً.</span>}
    </div>
  );
};
