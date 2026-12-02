import React, { useEffect, useState } from 'react';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { CheckCircle2, Download, PlusSquare, Share, Smartphone, WifiOff, X } from 'lucide-react';

export const PWAInstallButton: React.FC<{ variant?: 'topbar' | 'card' }> = ({ variant = 'topbar' }) => {
  const { isInstallable, isInstalled, isIOS, isOfflineReady, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  useEffect(() => {
    if (!showIOSGuide) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowIOSGuide(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showIOSGuide]);

  const iosDialog = showIOSGuide ? (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      dir="rtl"
      onClick={(e) => { if (e.target === e.currentTarget) setShowIOSGuide(false); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pwa-ios-dialog-title"
        className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 text-right"
      >
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <h3 id="pwa-ios-dialog-title" className="text-sm font-bold text-slate-900">تثبيت المنظومة على iPad / iPhone</h3>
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
              اضغط على زر <strong>المشاركة (Share)</strong> <Share className="w-3.5 h-3.5 inline mx-1 text-blue-600" aria-hidden="true" /> في شريط أدوات Safari.
            </p>
          </div>
          <div className="flex items-start gap-2.5">
            <div className="w-6 h-6 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center shrink-0">
              2
            </div>
            <p>
              مرر للأسفل واضغط على <strong>إضافة إلى الشاشة الرئيسية (Add to Home Screen)</strong> <PlusSquare className="w-3.5 h-3.5 inline mx-1 text-blue-600" aria-hidden="true" />.
            </p>
          </div>
          <div className="flex items-start gap-2.5">
            <div className="w-6 h-6 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center shrink-0">
              3
            </div>
            <p>افتح «مدار» من الشاشة الرئيسية كتطبيق مستقل؛ وسيتيح ذلك أيضاً تفعيل تنبيهات الجهاز الفورية على iOS.</p>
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
  ) : null;

  if (variant === 'card') {
    return (
      <>
        <section className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3" aria-labelledby="pwa-app-card-heading">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="pwa-app-card-heading" className="text-sm font-bold text-slate-800 flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-blue-600" aria-hidden="true" />
              تطبيق مدار على هذا الجهاز (PWA)
            </h2>
            <div className="flex flex-wrap items-center gap-1.5">
              {isInstalled && (
                <span className="inline-flex items-center gap-1 text-2xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2 py-1">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  مثبّت كتطبيق مستقل
                </span>
              )}
              {isOfflineReady && (
                <span className="inline-flex items-center gap-1 text-2xs font-bold text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-2 py-1">
                  <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
                  واجهة مدار متاحة دون اتصال
                </span>
              )}
            </div>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            ثبّت «مدار» كتطبيق مستقل للحصول على نافذة كاملة بدون شريط متصفح، واختصارات سريعة، وشارة عدد التنبيهات، واستمرارية العمل عند ضعف الاتصال.
          </p>
          {!isInstalled && (
            <div className="flex flex-wrap items-center gap-2">
              {isInstallable ? (
                <button
                  type="button"
                  onClick={() => void install()}
                  className="inline-flex min-h-11 items-center gap-1.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  تثبيت تطبيق مدار
                </button>
              ) : isIOS ? (
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(true)}
                  className="inline-flex min-h-11 items-center gap-1.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  طريقة التثبيت على iPhone / iPad
                </button>
              ) : (
                <p className="text-2xs text-slate-500">
                  يمكنك تثبيت التطبيق من قائمة المتصفح (خيار «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية»).
                </p>
              )}
            </div>
          )}
        </section>
        {iosDialog}
      </>
    );
  }

  // Topbar variant: hide if already running as installed standalone app
  if (isInstalled) {
    return null;
  }

  // Chromium / Desktop / Android flow (visible on mobile AND desktop)
  if (isInstallable) {
    return (
      <button
        id="pwa-install-button"
        type="button"
        onClick={() => void install()}
        className="inline-flex items-center justify-center gap-1.5 min-w-11 min-h-11 sm:min-h-10 px-2.5 sm:px-3 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-lg text-xs font-semibold transition-colors"
        title="تثبيت المنظومة كتطبيق رسمي مستقل على هذا الجهاز"
        aria-label="تثبيت تطبيق مدار"
      >
        <Download className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-blue-600" aria-hidden="true" />
        <span className="hidden md:inline">تثبيت التطبيق</span>
      </button>
    );
  }

  // iOS Safari / iPadOS flow
  if (isIOS) {
    return (
      <>
        <button
          id="pwa-ios-install-button"
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex items-center justify-center gap-1.5 min-w-11 min-h-11 sm:min-h-10 px-2.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-lg text-xs font-semibold transition-colors"
          title="تثبيت التطبيق على أجهزة آبل / آيباد"
          aria-label="تثبيت التطبيق على آيفون وآيباد"
        >
          <Download className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-blue-600" aria-hidden="true" />
          <span className="hidden sm:inline">تثبيت التطبيق</span>
        </button>
        {iosDialog}
      </>
    );
  }

  return null;
};
