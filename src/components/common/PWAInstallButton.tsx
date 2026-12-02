import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { notify } from '../../services/notify';
import { Modal } from './Modal';

const NOTICE_KEY = 'madar:pwa-install-notice';
let noticeSeen = false;

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [guide, setGuide] = useState(false);
  const available = !isInstalled && (isInstallable || isIOS);

  useEffect(() => {
    if (!available || noticeSeen) return;
    const timer = window.setTimeout(() => {
      if (noticeSeen) return;
      noticeSeen = true;
      try {
        if (Number(localStorage.getItem(NOTICE_KEY)) > Date.now()) return;
        localStorage.setItem(NOTICE_KEY, String(Date.now() + 14 * 24 * 60 * 60_000));
      } catch { /* Show the reminder at most once in this open app. */ }
      notify({
        type: 'info', title: 'ثبّت مدار على جهازك',
        message: 'افتح مدار من الشاشة الرئيسية وواصل العمل المدعوم عند انقطاع الشبكة.',
        action: { label: 'خيارات التثبيت', run: () => setGuide(true) },
        duration: 12_000,
      });
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [available]);

  if (!available && !guide) return null;
  return <>
    {available && <button id="pwa-install-button" type="button" onClick={() => setGuide(true)}
      className="workspace-icon-button shrink-0" title="تثبيت مدار" aria-label="تثبيت مدار">
      <Download className="size-5" aria-hidden="true" />
    </button>}
    <Modal isOpen={guide && !isInstalled} onClose={() => setGuide(false)} title="تثبيت مدار" maxWidth="sm">
      <div className="grid gap-4 text-sm text-slate-700">
        <p>بعد التثبيت افتح مدار مرة مع اتصال. أثناء الجلسة المفتوحة تُرسل التغييرات المدعومة عند عودة الشبكة.</p>
        {isIOS && !isInstallable ? <ol className="grid list-decimal gap-2 ps-5">
          <li>افتح مدار في Safari واضغط «مشاركة».</li>
          <li>اختر «إضافة إلى الشاشة الرئيسية» ثم «إضافة».</li>
        </ol> : isInstallable ? <button type="button" onClick={() => void install()}
          className="min-h-11 justify-self-start rounded-lg bg-blue-700 px-4 font-bold text-white hover:bg-blue-800">
          تثبيت التطبيق
        </button> : <p role="status">يمكنك متابعة التثبيت من قائمة المتصفح إذا ظهر فيها خيار «تثبيت التطبيق».</p>}
      </div>
    </Modal>
  </>;
}
