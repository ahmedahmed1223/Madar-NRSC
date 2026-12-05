import { useEffect, useState } from 'react';
import { Smartphone, WifiOff } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { PWAInstallButton } from './PWAInstallButton';
import { navigateTo } from '../../services/uiEvents';

const MOBILE = '(max-width: 767px), (hover: none) and (pointer: coarse)';
const WEEK = 7 * 24 * 60 * 60 * 1000;
const GUIDE = '/guide/howto-offline';
const temporaryPreferences = new Map<string, string>();
const storageKey = (id: string) => 'madar.pwa-offline-intro.' + id;

function isDue(key: string) {
  let preference = temporaryPreferences.get(key);
  let legacy = 0;
  try {
    preference = localStorage.getItem(key) ?? preference;
    legacy = Number(localStorage.getItem('madar_pwa_prompt_dismissed_at'));
  } catch {
    // Use the current app session when the browser blocks persistent storage.
  }
  if (preference === 'seen' || preference === 'hidden') return false;
  if (preference && Number(preference) > Date.now()) return false;
  return !legacy || Date.now() - legacy >= WEEK;
}

function remember(key: string, value: string) {
  temporaryPreferences.set(key, value);
  try { localStorage.setItem(key, value); } catch { /* Kept for the current app session. */ }
}

export function PWAMobilePrompt({ userId }: { userId: string }) {
  const key = storageKey(userId);
  const { isInstalled } = usePWAInstall();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const screen = window.matchMedia(MOBILE);
    const showIfDue = () => {
      if (screen.matches && isDue(key)) {
        setVisible(true);
        remember(key, 'seen');
      } else if (!screen.matches) {
        setVisible(false);
      }
    };
    showIfDue();
    screen.addEventListener('change', showIfDue);
    return () => screen.removeEventListener('change', showIfDue);
  }, [key]);

  const dismiss = (value: string) => {
    remember(key, value);
    setVisible(false);
  };
  if (!visible) return null;
  return <section aria-labelledby="pwa-mobile-intro" className="rounded-xl border border-blue-200 bg-blue-50 p-4">
    <div className="flex items-start gap-3">
      <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-blue-100 text-blue-800">
        {isInstalled ? <WifiOff size={20} aria-hidden="true" /> : <Smartphone size={20} aria-hidden="true" />}
      </div>
      <div className="min-w-0 space-y-1">
        <h2 id="pwa-mobile-intro" className="text-base font-bold text-slate-900">
          {isInstalled ? 'العمل دون اتصال في مدار' : 'ثبّت مدار للعمل من الجوال'}
        </h2>
        <p className="max-w-3xl text-sm leading-relaxed text-slate-700">
          يجهّز مدار بيانات العمل بعد تسجيل الدخول. قبل الانقطاع، انتظر ظهور «بيانات العمل جاهزة على هذا الجهاز» في الرئيسية.
        </p>
      </div>
    </div>
    <div className="mt-3 flex flex-wrap gap-2 text-sm">
      <PWAInstallButton variant="intro" />
      <a href={GUIDE} onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        dismiss('seen');
        navigateTo.emit(GUIDE);
      }} className="inline-flex min-h-11 items-center rounded-lg border border-blue-300 bg-white px-3 font-bold text-blue-700 hover:bg-blue-100">
        شرح التثبيت والعمل دون اتصال
      </a>
      <button type="button" className="min-h-11 rounded-lg px-2 font-semibold text-slate-700 hover:bg-blue-100"
        onClick={() => dismiss(String(Date.now() + WEEK))}>ذكّرني بعد أسبوع</button>
      <button type="button" className="min-h-11 rounded-lg px-2 font-semibold text-slate-700 hover:bg-blue-100"
        onClick={() => dismiss('hidden')}>عدم العرض مجددًا</button>
    </div>
  </section>;
}
