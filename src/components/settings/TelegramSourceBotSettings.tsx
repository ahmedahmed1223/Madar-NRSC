import React, { useEffect, useRef, useState } from 'react';
import { ApiError, apiFetch } from '../../services/http';

const endpoint = '/api/v1/admin/sources/telegram-bot';
type Status = {source: 'settings' | 'server' | 'none'; serverFallback: boolean; canSave: boolean; revision: string | null};
const button = 'min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold disabled:opacity-50';

export function TelegramSourceBotSettings() {
  const field = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [message, setMessage] = useState('');
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [load, setLoad] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    setStatus(null); setMessage(''); setConfirmRemoval(false);
    apiFetch<{data: Status}>(endpoint, {signal: ctl.signal, cache: 'no-store'}).then(r => {
      if (!ctl.signal.aborted) setStatus(r.data);
    }).catch(() => { if (!ctl.signal.aborted) setMessage('تعذر تحميل إعداد بوت المصادر. تحقّق من صلاحيتك أو أعد المحاولة.'); });
    return () => ctl.abort();
  }, [load]);
  async function act(action: 'test' | 'save' | 'remove') {
    if (!status || running.current) return;
    const token = action === 'save' ? field.current?.value.trim() : '';
    if (action === 'save' && !token) { setMessage('أدخل رمز البوت الجديد.'); field.current?.focus(); return; }
    if (field.current && action !== 'test') field.current.value = '';
    running.current = true; setBusy(true); setMessage('');
    try {
      if (action === 'test') {
        const {data} = await apiFetch<{data: {username: string}}>(endpoint + '/test', {method: 'POST', json: {}});
        setMessage('استجاب البوت @' + data.username + '. لا يوجد Webhook. اختبر عضويته من شاشة القناة.');
      } else {
        const {data} = await apiFetch<{data: Status}>(endpoint, {method: action === 'save' ? 'PUT' : 'DELETE',
          json: action === 'save' ? {token, revision: status.revision} : {revision: status.revision}});
        setStatus(data); setConfirmRemoval(false);
        setMessage(action === 'save' ? 'تم التحقق وحفظ الرمز. يمكنك الآن اختبار القناة.' :
          data.source === 'server' ? 'أزيل الرمز المحفوظ وعاد الجلب لاستخدام إعداد الخادم.' : 'أزيل الربط. لن تُجلب منشورات جديدة آليًا.');
      }
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : 'لم يكتمل الطلب. أعد تحميل الحالة قبل إعادة المحاولة.');
    } finally { running.current = false; setBusy(false); }
  }
  return <section id="telegram-source-bot-settings" aria-labelledby="telegram-source-bot-heading" className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4">
    <h3 id="telegram-source-bot-heading" className="font-bold">بوت مصادر تيليجرام</h3>
    <p className="text-sm">يجلب منشورات القنوات إلى شاشة المصادر. هذا الربط مستقل عن إرسال التنبيهات.</p>
    <ol className="list-decimal space-y-1 ps-5 text-sm">
      <li>افتح <bdi>@BotFather</bdi> في تيليجرام واختر <code dir="ltr">/newbot</code>. احتفظ بالرمز لنفسك ولا ترسله في محادثة.</li>
      <li>أضف البوت إلى القناة العامة التي تديرها. إذا طلب تيليجرام إضافته مشرفًا، امنحه أقل الصلاحيات؛ لا يحتاج إلى نشر الرسائل أو تعديلها أو حذفها.</li>
      <li>الصق الرمز أدناه واختر «تحقّق واحفظ». استخدم بوتًا مخصصًا؛ لا تربطه بـ Webhook أو برنامج جلب آخر، ولا تستخدم بوت التنبيهات.</li>
      <li>من إعداد المصدر اختر «تيليجرام»، أدخل رابط القناة العامة واختبر العضوية ثم فعّل الجلب واحفظ. انشر منشورًا جديدًا في قناة الاختبار وتحقّق من وصوله بعد دورة الجلب. لا يُستورد الأرشيف السابق.</li>
    </ol>
    {status && <>
      <p className="text-sm font-semibold">حالة الربط: {status.source === 'settings' ? 'رمز محفوظ في مدار' : status.source === 'server' ? 'يستخدم رمز الخادم' : 'لم يُضبط رمز بوت المصادر'}</p>
      {!status.canSave && <p className="text-sm">الخزنة غير مهيأة للحفظ. يضبط مسؤول الاستضافة مفتاح تشفير الأسرار <bdi>STORED_SECRETS_KEY</bdi> مرة واحدة. بعد ذلك تُدار رموز البوت من هنا.</p>}
      {status.canSave && <label className="grid gap-1 text-sm">رمز البوت الجديد
        <input type="password" autoComplete="new-password" spellCheck={false} dir="ltr" ref={field} disabled={busy} maxLength={181} className="min-h-11 rounded-lg border px-3" />
      </label>}
      <div className="flex flex-wrap gap-2">
        {status.canSave && <button type="button" className={button} disabled={busy} onClick={() => void act('save')}>تحقّق واحفظ</button>}
        {status.source !== 'none' && <button type="button" className={button} disabled={busy} onClick={() => void act('test')}>اختبر البوت الحالي</button>}
        {status.source === 'settings' && !confirmRemoval && <button type="button" className={button} disabled={busy} onClick={() => setConfirmRemoval(true)}>إزالة الرمز المحفوظ</button>}
      </div>
      {confirmRemoval && <div className="flex flex-wrap items-center gap-2 text-sm"><span>{status.serverFallback ? 'سيعود الجلب إلى رمز الخادم بعد الإزالة.' : 'سيتوقف جلب منشورات القنوات بعد الإزالة.'}</span>
        <button type="button" className={button} disabled={busy} onClick={() => void act('remove')}>تأكيد الإزالة</button>
        <button type="button" className={button} disabled={busy} onClick={() => setConfirmRemoval(false)}>إلغاء</button></div>}
    </>}
    <p role="status" aria-live="polite" className="text-sm">{busy ? 'جارٍ الاتصال…' : message || (!status ? 'جارٍ تحميل الإعداد…' : '')}</p>
    {!!message && !busy && <button type="button" className={button + ' justify-self-start'} onClick={() => setLoad(n => n + 1)}>تحديث الحالة</button>}
  </section>;
}
