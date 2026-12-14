import { useState } from 'react';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { useUiStyle } from '../../hooks/useUiStyle';
import { CheckCircle2, Download, Smartphone, WifiOff } from 'lucide-react';
import { Modal } from './Modal';

const action = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold disabled:opacity-60';

export function PWAInstallButton({ variant = 'topbar' }: { variant?: 'topbar' | 'card' | 'intro' }) {
  const { isInstallable, isInstalled, isIOS, isOfflineReady, install } = usePWAInstall();
  const { isClassic } = useUiStyle();
  const [showGuide, setShowGuide] = useState(false);
  const [installing, setInstalling] = useState(false);

  async function openInstall() {
    if (!isInstallable) { setShowGuide(true); return; }
    setInstalling(true);
    try {
      if (!await install()) setShowGuide(true);
    } finally { setInstalling(false); }
  }

  const guide = <Modal isOpen={showGuide} onClose={() => setShowGuide(false)} title="تثبيت تطبيق مدار" maxWidth="md">
    <div className="space-y-3 text-sm leading-relaxed text-slate-700">
      <p>افتح مدار في نافذة عادية وعلى اتصال آمن.</p>
      {isIOS ? <p>من Safari اضغط «مشاركة» ثم «إضافة إلى الشاشة الرئيسية». فعّل «فتح كتطبيق ويب» إن ظهر الخيار، ثم افتح مدار من شاشتك الرئيسية.</p> :
        <ul className="list-disc space-y-2 ps-5">
          <li>في Vivaldi على الحاسوب ابحث عن رمز التثبيت بجانب العنوان، أو افتح قائمة تبويب مدار واختر تطبيقات الويب التقدمية.</li>
          <li>على Android افتح قائمة الصفحة واختر «تثبيت» أو «إضافة إلى الشاشة الرئيسية» إذا أتاح المتصفح الخيار. في Opera ابحث ضمن خيارات «إضافة إلى».</li>
          <li>على الحاسوب ابحث عن «تثبيت التطبيق» في قائمة المتصفح أو بجانب عنوان الصفحة. يتغير توفر الخيار حسب المتصفح وإعداداته.</li>
        </ul>}
      <p>يمكن لمدار تجهيز بيانات العمل على المتصفحات التي تدعم العمل دون اتصال، حتى قبل التثبيت.</p>
    </div>
  </Modal>;

  const trigger = !isInstalled && <button id={variant === 'topbar' ? 'pwa-install-button' : undefined}
    type="button" onClick={event => { event.currentTarget.focus(); void openInstall(); }} disabled={installing}
    className={action + (variant === 'topbar'
      ? (isClassic ? ' min-w-11 border border-slate-300 bg-white text-slate-700 hover:bg-slate-50' : ' min-w-11 border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 rounded-xl shadow-2xs')
      : ' bg-blue-600 text-white hover:bg-blue-700')}
    title={isInstallable ? 'تثبيت تطبيق مدار' : 'طريقة تثبيت تطبيق مدار'}
    aria-label={installing ? 'جارٍ فتح التثبيت' : isInstallable ? (variant === 'intro' ? 'تثبيت مدار' : 'تثبيت تطبيق مدار') : 'طريقة تثبيت تطبيق مدار'}>
    <Download size={16} aria-hidden="true" className="shrink-0" />
    <span className={variant === 'topbar' ? (isClassic ? 'hidden md:inline' : 'hidden 2xl:inline') : undefined}>
      {installing ? 'جارٍ فتح التثبيت…' : isInstallable ? 'تثبيت التطبيق' : 'طريقة التثبيت'}
    </span>
  </button>;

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
          {trigger}
        </section>
        {guide}
      </>
    );
  }

  return <>{trigger}{guide}</>;
}
