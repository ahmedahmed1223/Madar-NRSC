import { useEffect, useState } from 'react';
import { offlineWorkLogProtection } from '../../services/offlineWorkLog';

export function OfflineAccessStatus() {
  const [message, setMessage] = useState('جارٍ التحقق من جاهزية الجهاز…');
  useEffect(() => {
    let active = true;
    void offlineWorkLogProtection().then(protection => {
      if (!active) return;
      const verified = protection?.verifiedAt ? ' · آخر تحقق على الجهاز ' + new Date(protection.verifiedAt).toLocaleString('ar') : '';
      const access = protection?.mode === 'passphrase' ? 'المساحة المحفوظة تتطلب عبارة المرور.'
        : protection?.canOpenOffline ? 'يمكن فتح الأقسام المجهّزة فقط دون اتصال.'
          : protection ? 'يلزم الاتصال لتجديد جلسة الجهاز.' : 'هذا الجهاز غير مجهّز. اتصل بالخادم لتسجيل الدخول أولًا.';
      setMessage(access + verified);
    }).catch(() => { if (active) setMessage('تعذّر فحص الجهاز. يلزم الاتصال لتسجيل الدخول.'); });
    return () => { active = false; };
  }, []);
  return <p className="text-xs leading-5" aria-live="polite">{message}</p>;
}
