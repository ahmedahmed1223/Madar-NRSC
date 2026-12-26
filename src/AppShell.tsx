import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Loader2, AlertTriangle } from 'lucide-react';
import { authClient, SessionInfo } from './services/authClient';
import { setBroadcastAppearance } from './services/theme';
import { clearTerminalSession, hasTerminalDrafts, sharedTerminalEnabled } from './services/sharedTerminal';
import { confirmDialog } from './services/dialogs';
import { dataStore } from './services/dataStore';
import { ApiError, setPasswordChangeHandler, setUnauthorizedHandler } from './services/http';
import { interruptNewsTrashMoves } from './services/newsTrash';
import { LoginView } from './components/auth/LoginView';
import { ChangePasswordView } from './components/auth/ChangePasswordView';
import { hasPreparedOfflineShell } from './services/offlineAirShell';

import { offlineWorkLogProtection } from './services/offlineWorkLog';
import { OfflineAccessStatus } from './components/auth/OfflineAccessStatus';
import { automaticOfflineWorkspaceEnabled, offlineTabForPath, offlineWorkspacePreferenceKey, saveAutomaticOfflineWorkspace,
  type OfflineWorkspaceReadiness } from './services/offlineWorkspacePreference';
import { canFocus } from './shared/focus';
import { useFieldUploadSession } from './components/media/useFieldUploadSession';
import { syncAppBadge } from './hooks/usePWAInstall';
import type { OfflinePersonalTab } from './components/tasks/OfflinePersonalPanel';

const OfflineWorkLog = lazy(() => import('./components/tasks/OfflineWorkLog').then(module => ({ default: module.OfflineWorkLog })));
const App = lazy(() => import('./App'));

type Phase = 'checking' | 'login' | 'change-password' | 'loading-data' | 'ready' | 'error' | 'offline' | 'signing-out';

const FullScreenMessage: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="theme-fixed min-h-screen bg-[var(--madar-login-backdrop)] flex items-center justify-center p-4 font-sans text-white" dir="rtl">
    <div className="flex flex-col items-center gap-3 text-sm font-semibold text-center">{children}</div>
  </div>
);

function OfflineMessage({ retry, workLog, reason }: { retry: () => void; workLog?: () => void; reason?: string | null }) {
  const [airPrepared, setAirPrepared] = useState(false);
  useEffect(() => {
    let mounted = true;
    void hasPreparedOfflineShell().then(prepared => {
      if (mounted) setAirPrepared(prepared);
    });
    return () => { mounted = false; };
  }, []);
  return (
    <FullScreenMessage>
      <AlertTriangle className="w-8 h-8 text-amber-400" aria-hidden="true" />
      {reason && <span role="alert">{reason}</span>}
      <span role="status">{sharedTerminalEnabled()
        ? 'تحتاج هذه الجلسة إلى الاتصال. سيعيد مدار المحاولة تلقائيًا.'
        : 'غير متصل بالخادم. ستظل مسوداتك المحلية محفوظة، ويعيد مدار التحقق من الجلسة تلقائيًا عند عودة الاتصال.'}</span>
      {!sharedTerminalEnabled() && <OfflineAccessStatus />}
      <button type="button" onClick={retry} className="min-h-11 rounded-lg border border-slate-500 px-4">إعادة محاولة الاتصال</button>
      {workLog && <button type="button" onClick={workLog} className="min-h-11 rounded-lg bg-blue-700 px-4 font-bold text-white">فتح سجل العمل دون اتصال</button>}
      {airPrepared && <a
        href="/offline-air.html"
        className="inline-flex min-h-11 items-center rounded-lg bg-blue-600 px-4 font-semibold text-white hover:bg-blue-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-300"
      >
        فتح وضع الهواء دون اتصال
      </a>}
    </FullScreenMessage>
  );
}

/**
 * Authentication gate: resolves the session, forces a password change when required,
 * and loads the shared data from the server before the newsroom UI is rendered.
 */
export default function AppShell() {
  const [phase, setPhase] = useState<Phase>('checking');
  React.useLayoutEffect(() => {
    if (phase !== 'checking' && phase !== 'loading-data' && phase !== 'ready') setBroadcastAppearance(false);
  }, [phase]);
  const phaseRef = useRef<Phase>('checking');
  phaseRef.current = phase;
  const [workLogOpen, setWorkLogOpen] = useState(false);
  const workLogOpener = useRef<HTMLElement | null>(null);
  const [workLogStarted, setWorkLogStarted] = useState(false);
  const [automaticOffline, setAutomaticOffline] = useState(automaticOfflineWorkspaceEnabled);
  const [workLogStatus, setWorkLogStatus] = useState<OfflineWorkspaceReadiness>('preparing');
  const [offlineTab, setOfflineTab] = useState<OfflinePersonalTab>('achievements');
  const openWorkLog = (tab: OfflinePersonalTab = 'achievements') => {
    if (sharedTerminalEnabled()) return;
    workLogOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOfflineTab(tab); setWorkLogStarted(true); setWorkLogOpen(true);
  };
  useEffect(() => {
    if (workLogOpen) return;
    const opener = workLogOpener.current;
    workLogOpener.current = null;
    if (canFocus(opener)) opener.focus({ preventScroll: true });
  }, [workLogOpen]);
  const lockWorkLog = () => { setWorkLogOpen(false); setWorkLogStarted(false); setWorkLogStatus('preparing'); };
  const changeAutomaticOffline = useCallback((enabled: boolean) => {
    saveAutomaticOfflineWorkspace(enabled);
    setAutomaticOffline(enabled);
  }, []);
  useFieldUploadSession(phase === 'ready' && !sharedTerminalEnabled() ? authClient.getSession()?.user.id : undefined);
  const [workLogReady, setWorkLogReady] = useState(false);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === offlineWorkspacePreferenceKey || event.key === null) setAutomaticOffline(automaticOfflineWorkspaceEnabled());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  useEffect(() => {
    if (phase !== 'offline' || sharedTerminalEnabled()) return;
    let active = true;
    void offlineWorkLogProtection().then(protection => {
      if (!active) return;
      setWorkLogReady(Boolean(protection));
      if (automaticOffline && protection?.mode === 'device' && protection.canOpenOffline) {
        setOfflineTab(offlineTabForPath(window.location.pathname));
        setWorkLogStarted(true);
        setWorkLogOpen(true);
      }
    }).catch(() => { if (active) setWorkLogReady(false); });
    return () => { active = false; };
  }, [phase, automaticOffline]);
  useEffect(() => {
    if (phase === 'ready' && automaticOffline && !sharedTerminalEnabled()) setWorkLogStarted(true);
  }, [phase, automaticOffline]);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [slowLoad, setSlowLoad] = useState(false);
  useEffect(() => {
    if (phase !== 'loading-data') return;
    const timer = window.setTimeout(() => setSlowLoad(true), 12_000);
    return () => window.clearTimeout(timer);
  }, [phase]);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const logoutPending = useRef(false);
  const retryBoot = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (phase !== 'login' && phase !== 'signing-out' && phase !== 'change-password') return;
    const clearVisibleBadge = () => { if (!document.hidden) syncAppBadge(0); };
    clearVisibleBadge();
    document.addEventListener('visibilitychange', clearVisibleBadge);
    return () => document.removeEventListener('visibilitychange', clearVisibleBadge);
  }, [phase]);

  const enter = useCallback(async (session: SessionInfo) => {
    if (session.mustChangePassword) {
      lockWorkLog();
      setPhase('change-password');
      return;
    }
    setSlowLoad(false);
    setPhase('loading-data');
    // A 401 or forced password change may have stopped this store while its first read was pending.
    const active = () => authClient.getSession() === session && !session.mustChangePassword;
    try {
      await dataStore.start(session.user.id);
      if (active()) setPhase('ready');
    } catch (err) {
      if (!active()) return;
      dataStore.stop();
      const name = err instanceof Error ? err.name : '';
      if (name === 'TimeoutError' || name === 'AbortError' || err instanceof TypeError || !navigator.onLine) {
        setErrorMessage(name === 'TimeoutError' ? 'استغرق تحميل بيانات غرفة الأخبار وقتًا أطول من المتوقع.'
          : 'انقطع الاتصال أثناء تحميل بيانات غرفة الأخبار.');
        setPhase('offline');
        return;
      }
      // Keep the temporary outage distinct from a failed connection, without exposing server diagnostics.
      setErrorMessage(err instanceof ApiError && err.status === 503
        ? 'خدمة البيانات غير متاحة مؤقتاً'
        : 'تعذّر تحميل بيانات غرفة الأخبار من الخادم. أعد المحاولة بعد قليل.');
      setPhase('error');
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      // A 401 on the first session check just means nobody is signed in yet.
      const session = authClient.getSession();
      const trashInterrupted = session && interruptNewsTrashMoves(session);
      lockWorkLog();
      dataStore.stop();
      authClient.setSession(null);
      if (session) setNotice(trashInterrupted
        ? 'انتهت صلاحية الجلسة أثناء نقل خبر إلى السلة. سجّل الدخول بالحساب نفسه وتحقّق من سلة المحذوفات قبل إعادة المحاولة.'
        : 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً');
      setPhase('login');
    });
    // The server holds every request back until a temporary password is replaced: show that screen.
    setPasswordChangeHandler(() => {
      const session = authClient.getSession();
      if (!session) return;
      interruptNewsTrashMoves(session);
      authClient.requirePasswordChange();
      lockWorkLog();
      dataStore.stop();
      setPhase('change-password');
    });
    let checking = false;
    let disposed = false;
    const controller = new AbortController();
    const boot = async (showProgress = false) => {
      if (checking) return;
      setErrorMessage(null);
      if (navigator.onLine === false) return setPhase('offline');
      if (showProgress) setPhase('checking');
      checking = true;
      try {
        const session = await authClient.fetchSession(true, controller.signal);
        if (!disposed) {
          if (session) await enter(session);
          else {
            lockWorkLog();
            setPhase('login');
          }
        }
      } catch (error) {
        if (!disposed) {
          if (error instanceof ApiError && error.status >= 500) {
            setErrorMessage('تعذر تشغيل النظام بسبب خطأ مؤقت في الخادم. أعد المحاولة بعد لحظات.');
            setPhase('error');
          } else {
            setPhase('offline');
          }
        }
      } finally {
        checking = false;
      }
    };
    retryBoot.current = () => { void boot(true); };
    const resume = () => {
      if (phaseRef.current === 'offline' && document.visibilityState === 'visible') void boot();
    };
    const retryTimer = window.setInterval(resume, 15_000);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('online', resume);
    void boot(true);
    return () => {
      disposed = true;
      controller.abort();
      window.clearInterval(retryTimer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', resume);
      setUnauthorizedHandler(null);
      setPasswordChangeHandler(null);
      window.removeEventListener('online', resume);
    };
  }, [enter]);

  const handleLogin = async (email: string, password: string, totp?: string, rememberMe?: boolean) => {
    const session = await authClient.login(email, password, totp, rememberMe && !sharedTerminalEnabled());
    setNotice(null);
    await enter(session);
  };

  const handleLogout = useCallback(async () => {
    if (logoutPending.current) return;
    logoutPending.current = true;
    setLoggingOut(true);
    setLogoutError(null);
    try {
      let outcome: Awaited<ReturnType<typeof authClient.logout>>;
      try {
        await dataStore.flush();
      } catch {
        // unsent edits stay queued in this browser for the next sign-in
      }
      if (sharedTerminalEnabled()) {
        if (dataStore.pendingCount()) {
          setLogoutError('هناك تغييرات لم يؤكدها الخادم بعد. أبقِ الصفحة مفتوحة وأعد المحاولة بعد المزامنة.');
          return;
        }
        if (hasTerminalDrafts() && !await confirmDialog({
          title: 'مسودات مؤقتة في هذه الصفحة',
          message: 'ستُحذف المسودات غير المرسلة عند الخروج. اختر البقاء لحفظها على الخادم أولًا.',
          confirmLabel: 'تجاهل المسودات والخروج', cancelLabel: 'البقاء', danger: true,
        })) return;
      }
      try {
        outcome = await authClient.logout(() => {
          const session = authClient.getSession();
          if (session) interruptNewsTrashMoves(session);
          // Unmount the authenticated workspace before clearing its session and local copies.
          flushSync(() => { lockWorkLog(); setPhase('signing-out'); });
          dataStore.stop();
          clearTerminalSession();
        });
        if (outcome === 'cancelled') return;
      } catch {
        setLogoutError('تعذر إكمال تسجيل الخروج. تحقق من الاتصال ثم أعد المحاولة.');
        return;
      }
      setIsChangingPassword(false);
      setNotice(outcome === 'cleanup-failed'
        ? 'تم تسجيل الخروج. تعذّر حذف نسخ الهواء المشفّرة من هذا الجهاز.'
        : 'تم تسجيل الخروج بأمان. يمكنك الدخول بحساب آخر.');
      setPhase('login');
    } finally {
      logoutPending.current = false;
      setLoggingOut(false);
    }
  }, []);

  const handleChangePassword = async (currentPassword: string, newPassword: string) => {
    await authClient.changePassword(currentPassword, newPassword);
    setIsChangingPassword(false);
    if (phase === 'change-password') {
      const session = authClient.getSession();
      if (session) await enter(session);
    }
  };

  const offlineWorkLog = workLogStarted && <div hidden={!workLogOpen} className="fixed inset-0 z-[120]">
    <Suspense fallback={workLogOpen ? <FullScreenMessage><span role="status">جارٍ فتح السجل المحلي…</span></FullScreenMessage> : null}>
      <OfflineWorkLog visible={workLogOpen} currentUserId={authClient.getSession()?.user.id}
        canVerifyOnline={phase === 'ready'} initialTab={offlineTab} close={() => setWorkLogOpen(false)}
        automatic={automaticOffline} onAutomaticChange={changeAutomaticOffline} onReadiness={setWorkLogStatus} />
    </Suspense>
  </div>;

  const screen = (content: React.ReactNode) => <><div inert={workLogOpen || (loggingOut && sharedTerminalEnabled()) || undefined}>{content}</div>{offlineWorkLog}</>;
  if (phase === 'signing-out') return <FullScreenMessage><span role="status">جارٍ إكمال تسجيل الخروج…</span></FullScreenMessage>;
  if (phase === 'checking' || phase === 'loading-data') {
    return screen(
      <FullScreenMessage>
        <Loader2 className="w-8 h-8 animate-spin text-blue-400" aria-hidden="true" />
        <span role="status">{phase === 'checking' ? 'جارٍ التحقق من الجلسة...' : 'جارٍ تحميل بيانات غرفة الأخبار...'}</span>
        {phase === 'loading-data' && slowLoad && <p>الاتصال بطيء. ما زال تحميل البيانات جاريًا، ولا تحتاج إلى تكرار تسجيل الدخول.</p>}
      </FullScreenMessage>
    );
  }

  if (phase === 'offline') return screen(<OfflineMessage reason={errorMessage} retry={() => retryBoot.current()} workLog={workLogReady && !sharedTerminalEnabled() ? () => openWorkLog() : undefined} />);

  if (phase === 'login') return screen(<LoginView onLogin={handleLogin} notice={notice}
    automaticOffline={automaticOffline} onAutomaticOfflineChange={changeAutomaticOffline} />);

  if (phase === 'change-password') {
    return screen(<ChangePasswordView forced onSubmit={handleChangePassword} onLogout={handleLogout} loggingOut={loggingOut} logoutError={logoutError} />);
  }

  if (phase === 'error') {
    return screen(
      <FullScreenMessage>
        <AlertTriangle className="w-8 h-8 text-amber-400" aria-hidden="true" />
        <span role="alert">{errorMessage}</span>
        <button
          type="button"
          onClick={() => retryBoot.current()}
          className="mt-2 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold"
        >
          إعادة المحاولة
        </button>
      </FullScreenMessage>
    );
  }

  return screen(
    <>
      {(loggingOut || logoutError) && <div
        role={logoutError ? 'alert' : 'status'}
        className="fixed bottom-4 inset-x-4 z-[150] mx-auto max-w-xl rounded-lg border border-slate-300 bg-white p-4 text-sm text-slate-900 shadow-lg"
        dir="rtl"
      >
        {logoutError ? <div className="flex flex-wrap items-center gap-3">
          <p className="flex-1 min-w-0">{logoutError}</p>
          <button type="button" onClick={() => void handleLogout()} className="min-h-11 px-3 rounded-lg bg-blue-600 text-white font-semibold">إعادة المحاولة</button>
          <button type="button" onClick={() => setLogoutError(null)} className="min-h-11 px-3 rounded-lg border border-slate-300">إغلاق</button>
        </div> : <p className="flex items-center gap-2"><Loader2 className="size-4 animate-spin" aria-hidden="true" /> جارٍ إكمال الحفظ وتسجيل الخروج…</p>}
      </div>}
      <Suspense
        fallback={
          <FullScreenMessage>
            <Loader2 className="w-8 h-8 animate-spin text-blue-400" aria-hidden="true" />
            <span role="status">جارٍ فتح مساحة العمل...</span>
          </FullScreenMessage>
        }
      >
        <App onLogout={handleLogout} onChangePassword={() => setIsChangingPassword(true)} onOpenOfflineWorkLog={openWorkLog}
          offlineReadiness={automaticOffline ? workLogStatus : 'manual'} />
      </Suspense>
      {isChangingPassword && (
        <div className="fixed inset-0 z-[100]">
          <ChangePasswordView onSubmit={handleChangePassword} onCancel={() => setIsChangingPassword(false)} />
        </div>
      )}
    </>
  );
}
