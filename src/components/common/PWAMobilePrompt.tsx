import React, { useEffect, useState } from 'react';
import { BellRing, CheckCircle2, Download, PlusSquare, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { enablePush, pushSupport } from '../../services/push';
import { apiService } from '../../services/api';

const DISMISS_KEY = 'madar_pwa_prompt_dismissed_at';
const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

function isDismissedRecently(): boolean {
  try {
    const raw = window.localStorage.getItem(DISMISS_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    return Number.isFinite(ts) && Date.now() - ts < COOLDOWN_MS;
  } catch {
    return false;
  }
}

interface PWAMobilePromptProps {
  onOpenNotificationSettings?: () => void;
}

export const PWAMobilePrompt: React.FC<PWAMobilePromptProps> = ({ onOpenNotificationSettings }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [dismissed, setDismissed] = useState<boolean>(isDismissedRecently);
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushDone, setPushDone] = useState(false);
  const [pushError, setPushError] = useState('');

  const support = pushSupport();
  const notifPermission: NotificationPermission | 'unsupported' =
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';

  const canInstall = !isInstalled && (isInstallable || isIOS);
  const canEnablePush = support.ok && notifPermission === 'default' && !pushDone;

  useEffect(() => {
    if (!showIOSGuide) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowIOSGuide(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showIOSGuide]);

  if (dismissed || (!canInstall && !canEnablePush && !pushDone)) {
    return null;
  }

  const handleDismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {
      // Ignore storage errors in restricted browsing modes
    }
  };

  const handleEnablePush = async () => {
    setPushBusy(true);
    setPushError('');
    try {
      const delivery = await apiService.getDeliveryStatus();
      if (!delivery.publicKey) {
        if (onOpenNotificationSettings) {
          onOpenNotificationSettings();
        } else {
          setPushError('تنبيهات الجهاز غير مفعّلة على الخادم بعد. راجع إعدادات «تنبيهاتي».');
        }
        return;
      }
      await enablePush(delivery.publicKey);
      setPushDone(true);
    } catch (err: unknown) {
      setPushError(err instanceof Error ? err.message : 'تعذر تفعيل التنبيهات على هذا الجهاز.');
    } finally {
      setPushBusy(false);
    }
  };

  return (
    <>
      <section
        aria-label="تجربة تطبيق مدار والتنبيهات"
        className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex items-start gap-3 min-w-0">
          <div className="size-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
            <Smartphone className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-bold text-slate-900">
              {canInstall && canEnablePush
                ? 'ثبّت تطبيق «مدار» وفعّل التنبيهات الفورية'
                : canInstall
                  ? 'ثبّت «مدار» كتطبيق مستقل على جهازك'
                  : pushDone
                    ? 'تم تفعيل تنبيهات الجهاز بنجاح'
                    : 'فعّل تنبيهات الجهاز الفورية'}
            </p>
            <p className="text-xs text-slate-700 leading-relaxed">
              {pushDone
                ? 'ستصلك تنبيهات الأخبار العاجلة والمهام والإشارات مباشرة على هذا الجهاز.'
                : 'احصل على وصول أسرع، شاشة كاملة بدون شريط متصفح، وتنبيهات فورية للأخبار العاجلة والمهام.'}
            </p>
            {pushError && (
              <p role="alert" className="text-xs font-semibold text-red-700">
                {pushError}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canInstall && (
            <button
              type="button"
              onClick={() => (isInstallable ? void install() : setShowIOSGuide(true))}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-3.5 text-xs font-bold text-white transition-colors"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              تثبيت التطبيق
            </button>
          )}
          {canEnablePush && (
            <button
              type="button"
              disabled={pushBusy}
              onClick={() => void handleEnablePush()}
              className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3.5 text-xs font-bold transition-colors disabled:opacity-60 ${
                canInstall
                  ? 'border border-blue-300 bg-white hover:bg-blue-50 text-blue-700'
                  : 'bg-blue-600 hover:bg-blue-700 text-white'
              }`}
            >
              <BellRing className="w-4 h-4" aria-hidden="true" />
              {pushBusy ? 'جارٍ التفعيل…' : 'تفعيل الإشعارات'}
            </button>
          )}
          {pushDone && (
            <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700">
              <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
              مفعّلة
            </span>
          )}
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="إخفاء تذكير التطبيق والتنبيهات"
            className="inline-flex min-w-11 min-h-11 items-center justify-center rounded-lg text-slate-600 hover:bg-blue-100 hover:text-slate-900 transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </section>

      {showIOSGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
          dir="rtl"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowIOSGuide(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwa-mobile-ios-title"
            className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 text-right"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 id="pwa-mobile-ios-title" className="text-sm font-bold text-slate-900">
                تثبيت «مدار» على iPhone / iPad
              </h3>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                aria-label="إغلاق"
                className="min-w-11 min-h-11 inline-flex items-center justify-center text-slate-500 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs text-slate-600">
              <div className="flex items-start gap-2.5">
                <div className="w-6 h-6 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center shrink-0">
                  1
                </div>
                <p>
                  اضغط على زر <strong>المشاركة (Share)</strong>{' '}
                  <Share className="w-3.5 h-3.5 inline mx-1 text-blue-600" aria-hidden="true" /> في شريط أدوات Safari.
                </p>
              </div>
              <div className="flex items-start gap-2.5">
                <div className="w-6 h-6 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center shrink-0">
                  2
                </div>
                <p>
                  اختر <strong>إضافة إلى الشاشة الرئيسية (Add to Home Screen)</strong>{' '}
                  <PlusSquare className="w-3.5 h-3.5 inline mx-1 text-blue-600" aria-hidden="true" />.
                </p>
              </div>
              <div className="flex items-start gap-2.5">
                <div className="w-6 h-6 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center shrink-0">
                  3
                </div>
                <p>افتح «مدار» من الشاشة الرئيسية للاستفادة من التطبيق الكامل وتنبيهات iOS الفورية.</p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="mt-5 w-full min-h-11 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs transition-colors"
            >
              حسناً، فهمت
            </button>
          </div>
        </div>
      )}
    </>
  );
};
