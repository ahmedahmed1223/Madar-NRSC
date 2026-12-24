import React, { useEffect, useState } from 'react';
import { BellRing, Mail, Moon, Newspaper, Plus, Radio, Save, Send, Smartphone, Trash2, X, Zap } from 'lucide-react';
import type { User } from '../types';
import { apiService } from '../services/api';
import { ApiError } from '../services/http';
import { readTrials, startTrial, updateTrial, watchTrials } from '../services/pushTrials';
import { notify } from '../services/notify';
import { confirmSaved } from '../services/confirmSave';
import { currentPushSubscription, deviceDeliveryTips, disablePush, enablePush, pushSupport } from '../services/push';
import { useLiveData } from '../hooks/useLiveData';
import { useUnsavedChangesGuard } from '../hooks/useUnsavedChangesGuard';
import { RbacService } from '../services/rbacService';
import { assignedWorkOnly } from '../shared/assignedWork';
import { NotificationHistory } from '../components/layout/NotificationHistory';
import { PWAInstallButton } from '../components/common/PWAInstallButton';
import { DEFAULT_CHANNELS, MAX_WATCH_WORDS, normalizeWatchPhrase, NOTIFICATION_CATEGORIES, NotificationCategory, NotificationPrefs, wantsDelivery } from '../shared/notifications';

type Delivery = Awaited<ReturnType<typeof apiService.getDeliveryStatus>>;

const deviceName = (ua?: string) => {
  if (!ua) return 'جهاز';
  const os = /iPhone|iPad/.test(ua) ? 'آيفون/آيباد' : /Android/.test(ua) ? 'أندرويد' : /Mac OS/.test(ua) ? 'ماك' : /Windows/.test(ua) ? 'ويندوز' : /Linux/.test(ua) ? 'لينكس' : 'جهاز';
  const browser = /Edg(?:A|iOS)?\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Vivaldi\//.test(ua) ? 'Vivaldi' : /SamsungBrowser\//.test(ua) ? 'Samsung Internet' : /Chrome\//.test(ua) ? 'Chromium' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return `${os}${browser ? ` — ${browser}` : ''}`;
};

const soundGuides = {
  android: {
    label: 'أندرويد عام / Google Pixel',
    steps: 'من الإعدادات ← الإشعارات ← إشعارات التطبيقات، افتح مدار أو المتصفح الذي وصله الإشعار. اختر فئة التنبيه واضبطها على «تنبيه» بدل «صامت»، ثم اختر صوتًا.',
  },
  xiaomi: {
    label: 'Xiaomi / Redmi / POCO (MIUI أو HyperOS)',
    steps: 'من الإعدادات ← الإشعارات ومركز التحكم أو الإشعارات وشريط الحالة، افتح إشعارات التطبيقات ثم مدار أو المتصفح. افتح الفئة التي استقبلت الإشعار، مثل «عام» إن ظهرت، واختر نغمة بدل «بلا صوت».',
  },
  samsung: {
    label: 'Samsung (One UI)',
    steps: 'من الإعدادات ← الإشعارات ← إشعارات التطبيقات، اختر مدار أو المتصفح. إن لم تظهر الفئات، تحقق من خيار «إدارة فئات الإشعارات لكل تطبيق» في إعدادات الإشعارات المتقدمة إن كان متاحًا، ثم افتح الفئة واختر «تنبيه» وصوتًا.',
  },
  ios: {
    label: 'آيفون / آيباد',
    steps: 'أضف مدار إلى الشاشة الرئيسية وافتحه منها ثم فعّل التنبيهات فيه. تحقق من إعدادات النظام ← الإشعارات ← مدار، وفعّل السماح بالإشعارات والأصوات حيث تظهر. راجع وضع التركيز والمفتاح الصامت.',
  },
  desktop: {
    label: 'ويندوز / ماك / سطح المكتب',
    steps: 'اسمح بالإشعارات من إعدادات الموقع في المتصفح، ثم افتح إشعارات النظام وتحقق من أن المتصفح أو تطبيق مدار مسموح له بعرض التنبيهات وتشغيل الصوت. راجع وضع عدم الإزعاج.',
  },
} as const;

function DeviceSoundHelp() {
  const [device, setDevice] = useState<keyof typeof soundGuides>('android');
  return (
    <details className="rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs leading-relaxed text-slate-700">
      <summary className="min-h-8 cursor-pointer font-bold">وصل التنبيه بلا صوت أو لم يظهر؟</summary>
      <label className="mt-2 block font-bold">
        نوع الجهاز
        <select value={device} onChange={e => setDevice(e.target.value as keyof typeof soundGuides)}
          className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 font-normal">
          {Object.entries(soundGuides).map(([value, item]) => <option key={value} value={value}>{item.label}</option>)}
        </select>
      </label>
      {device !== 'ios' && device !== 'desktop' && <p className="mt-2">اضغط مطولًا على إشعار مدار الظاهر على الهاتف وافتح إعداداته لتصل إلى التطبيق أو المتصفح والفئة التي أرسلته فعلًا. إذا لم يظهر إشعار، اتبع المسار التالي:</p>}
      <p className="mt-2">{soundGuides[device].steps}</p>
      {device === 'xiaomi' && <a href="https://www.mi.com/global/support/faq/details/KA-492686/" target="_blank" rel="noreferrer" className="mt-1 inline-block rounded text-blue-800 underline">دليل Xiaomi الرسمي</a>}
      <p className="mt-2">قد تختلف أسماء القوائم حسب الجهاز والإصدار. الصوت يتحكم به الجهاز، وليس مدار.</p>
    </details>
  );
}

function WatchWordsEditor({ label, words, disabled, onChange }: {
  label: string;
  words: string[];
  disabled: boolean;
  onChange: (words: string[]) => void;
}) {
  const [input, setInput] = useState('');
  const add = () => {
    const word = input.trim();
    if (!word) return;
    const key = normalizeWatchPhrase(word);
    if (!key) return notify({ type: 'warning', message: 'أدخل كلمة أو عبارة للمتابعة' });
    if (words.some(existing => normalizeWatchPhrase(existing) === key)) return setInput('');
    if (words.length >= MAX_WATCH_WORDS) return notify({ type: 'warning', message: `الحد الأقصى ${MAX_WATCH_WORDS} كلمة` });
    onChange([...words, word]);
    setInput('');
  };
  return (
    <div>
      {words.length > 0 && (
        <ul className="flex flex-wrap gap-1.5 mb-2" aria-label={label}>
          {words.map((word, index) => (
            <li key={`${index}-${word}`} className="inline-flex min-w-0 items-center gap-1 text-xs bg-blue-50 text-blue-800 border border-blue-200 rounded-lg px-2 py-1">
              <span className="break-all">{word}</span>
              <button type="button" disabled={disabled} className="grid size-11 shrink-0 place-items-center rounded" aria-label={`حذف ${word}`} onClick={() => onChange(words.filter((_, position) => position !== index))}>
                <X className="w-3 h-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <input
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              add();
            }
          }}
          maxLength={60}
          disabled={disabled}
          placeholder="مثال: الخرطوم أو وزير الطاقة"
          aria-label={label}
          className="min-h-11 min-w-0 flex-1 px-3 py-2 rounded-xl border border-slate-200 text-xs"
        />
        <button type="button" disabled={disabled} onClick={add} className="inline-flex min-h-11 items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-bold">
          <Plus className="w-3.5 h-3.5" /> إضافة
        </button>
      </div>
    </div>
  );
}

/** Each colleague manages delivery and chooses which newsroom stories and agency wires to watch. */
export const NotificationSettingsView: React.FC<{ currentUser: User }> = ({ currentUser }) => <AccountNotificationSettings key={currentUser.id} currentUser={currentUser} />;

function AccountNotificationSettings({ currentUser }: { currentUser: User }) {
  const revision = useLiveData(['notificationPrefs']);
  const [trials, setTrials] = useState(() => readTrials(currentUser.id));
  useEffect(() => watchTrials(() => setTrials(readTrials(currentUser.id))), [currentUser.id]);
  const [prefs, setPrefs] = useState<NotificationPrefs>(() => apiService.getMyNotificationPrefs());
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [deliveryError, setDeliveryError] = useState('');
  const [thisDevice, setThisDevice] = useState<string | null | undefined>();
  const [deviceReadError, setDeviceReadError] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | null>(() => pushSupport().ok ? Notification.permission : null);
  const [busy, setBusy] = useState('');
  const [testStatus, setTestStatus] = useState<{ key: string; ok: boolean; message: string } | null>(null);
  const support = pushSupport();
  useUnsavedChangesGuard(dirty);
  const restricted = assignedWorkOnly((permission) => RbacService.hasPermission(currentUser, permission));
  const canNews = !restricted && RbacService.canOpenScreen(currentUser, 'news');
  const canWires = !restricted && RbacService.canOpenScreen(currentUser, 'wires');
  const visibleCategories = NOTIFICATION_CATEGORIES.filter((c) => {
    if (c.id === 'news-keyword') return false;
    if (c.id === 'news') return canNews;
    if (c.id === 'wire') return canWires;
    if (c.id === 'bulletin') return !restricted && RbacService.canOpenScreen(currentUser, 'bulletins');
    if (c.id === 'booking') return !restricted && RbacService.canOpenScreen(currentUser, 'bookings');
    if (c.id === 'diary') return !restricted && RbacService.canOpenScreen(currentUser, 'diary');
    if (c.id === 'message' || c.id === 'channel-message') return !restricted && RbacService.canOpenScreen(currentUser, 'messages');
    if (c.id === 'request') return RbacService.canOpenScreen(currentUser, 'requests');
    if (c.id === 'assignment' || c.id === 'assignment-reminder') {
      return RbacService.canOpenScreen(currentUser, 'cards') || RbacService.canOpenScreen(currentUser, 'tasks');
    }
    return true;
  });

  const loadDelivery = async () => {
    const localRead = currentPushSubscription().then(sub => {
      setThisDevice(sub?.endpoint || null);
      setDeviceReadError(false);
    }, () => {
      setThisDevice(null);
      setDeviceReadError(true);
    });
    setPermission(pushSupport().ok ? Notification.permission : null);
    try {
      setDelivery(await apiService.getDeliveryStatus());
      setDeliveryError('');
    } catch (err: any) {
      setDelivery(null);
      setDeliveryError(err?.message || 'تعذر قراءة حالة التنبيهات');
    }
    await localRead;
  };
  useEffect(() => {
    loadDelivery();
  }, []);
  useEffect(() => {
    if (!dirty && !saving) setPrefs(apiService.getMyNotificationPrefs());
  }, [revision, dirty, saving]);

  const update = (patch: Partial<NotificationPrefs>) => {
    setPrefs((p) => ({ ...p, ...patch }));
    setDirty(true);
  };
  const setChannel = (cat: NotificationCategory, channel: 'email' | 'push', value: boolean) =>
    update({ channels: { ...prefs.channels, [cat]: { ...DEFAULT_CHANNELS[cat], ...prefs.channels[cat], [channel]: value } } });

  const save = async () => {
    if (saving || !dirty) return;
    setSaving(true);
    try {
      const next = apiService.saveMyNotificationPrefs(prefs);
      if (await confirmSaved('notificationPrefs', next.id, 'حُفظت إعدادات تنبيهاتك')) {
        setPrefs(next);
        setDirty(false);
      }
    } catch (err: any) {
      notify({ type: 'error', title: 'تعذر الحفظ', message: err?.message });
    } finally {
      setSaving(false);
    }
  };

  const run = async (key: string, fn: () => Promise<void>, ok: string) => {
    setBusy(key);
    const testing = key === 'test-push' || key === 'test-mail';
    if (testing) setTestStatus(null);
    try {
      await fn();
      if (testing) setTestStatus({ key, ok: true, message: ok });
      notify({ type: 'success', message: ok });
      await loadDelivery();
    } catch (err: any) {
      if (testing) setTestStatus({ key, ok: false, message: err?.message || 'تعذر إرسال التجربة.' });
      notify({ type: 'error', title: 'تعذر التنفيذ', message: err?.message });
    } finally {
      setBusy('');
    }
  };

  const thisRegistered = !!thisDevice && !!delivery?.devices.some((d) => d.endpoint === thisDevice);
  const canEnable = delivery && !!delivery.publicKey && !busy && permission !== 'denied';
  const hasQuietHours = !!prefs.quietFrom && !!prefs.quietTo && prefs.quietFrom !== prefs.quietTo;
  const testCurrentDevice = async () => {
    const fresh = await currentPushSubscription();
    if (Notification.permission !== 'granted' || !fresh?.endpoint || fresh.endpoint !== thisDevice) {
      throw new Error('تغيّر إذن هذا الجهاز أو اشتراكه. حدّث الحالة ثم أعد المحاولة.');
    }
    try {
      const trial = startTrial(currentUser.id);
      const accepted = await apiService.testPushDevice(fresh.endpoint, trial);
      updateTrial(currentUser.id, trial, { accepted });
      if (!accepted) {
        throw new Error('لم تؤكد خدمة الدفع قبول التجربة لهذا الجهاز. حدّث الحالة وجدّد تسجيله عند الحاجة.');
      }
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 405)) {
        throw new Error('لم يتوفر اختبار هذا الجهاز. حدّث الحالة وتأكد من تسجيل الجهاز. إن استمرت المشكلة، تحقق مع المدير من إصدار الخادم.');
      }
      throw error;
    }
  };

  return (
    <div data-midone-admin="alerts" className="space-y-5 max-w-4xl">
      <div data-midone-admin-heading className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <BellRing className="w-5 h-5 text-blue-600" />
            تنبيهاتي
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            قنوات البريد والدفع تخص حسابك. تفعيل الدفع أو إيقافه على هذا المتصفح يغيّر اشتراك هذا الجهاز.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void save()}
          disabled={!dirty || saving}
          className="inline-flex min-h-11 items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-xs font-bold"
        >
          <Save className="w-4 h-4" />
          {saving ? 'بانتظار تأكيد الخادم…' : 'حفظ الإعدادات'}
        </button>
      </div>

      <NotificationHistory currentUser={currentUser} />

      {canNews && (
        <section className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3" aria-labelledby="news-watch-words-heading">
          <h2 id="news-watch-words-heading" className="text-sm font-bold text-slate-800 flex items-center gap-2">
            <Newspaper className="w-4 h-4 text-blue-600" />
            كلمات متابعة الأخبار
          </h2>
          <p className="text-xs text-slate-600">يظهر تنبيه في الجرس فور حفظ خبر جديد أو تحديث يضيف كلمة تتابعها إلى العنوان أو الملخص أو النص أو الوسوم.</p>
          <WatchWordsEditor label="كلمة لمتابعة الأخبار" words={prefs.newsWatchWords || []} disabled={saving} onChange={newsWatchWords => update({ newsWatchWords })} />
        </section>
      )}

      <PWAInstallButton variant="card" />

      {/* Devices */}
      <section className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3" aria-label="الأجهزة والبريد">
        <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
          <Smartphone className="w-4 h-4 text-blue-600" />
          الأجهزة والبريد
        </h2>
        {deliveryError && <p role="alert" className="text-xs text-rose-700">{deliveryError}</p>}
        <div className="grid sm:grid-cols-2 gap-3">
          <div className="p-3 rounded-xl border border-slate-200 space-y-2">
            <p className="text-xs font-bold text-slate-700">تنبيهات هذا الجهاز (هاتف / حاسوب)</p>
            {testStatus?.key === 'test-push' && <p role={testStatus.ok ? 'status' : 'alert'} className={`text-xs ${testStatus.ok ? 'text-emerald-800' : 'text-rose-800'}`}>{testStatus.message}</p>}
            {!!trials.length && <details className="text-xs">
              <summary className="cursor-pointer py-3 font-bold">سجل التجارب على هذا الجهاز ({trials.length})</summary>
              <ol className="divide-y">{trials.map(trial => <li key={trial.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>{new Date(trial.sentAt).toLocaleString('ar')} · {trial.accepted ? 'قُبل الطلب' : 'القبول غير مؤكد'} · {trial.openedAt ? 'فُتح رابط التجربة ' + new Date(trial.openedAt).toLocaleTimeString('ar') : 'الفتح غير مؤكد'}</span>
                <label>إفادتي
                  <select className="ms-2 min-h-11 rounded-lg border px-2" value={trial.feedback || ''} onChange={event => updateTrial(currentUser.id, trial.id, { feedback: event.target.value })}>
                    <option value="">الظهور والصوت غير مؤكدين</option>
                    <option value="sound">ظهر مع صوت</option>
                    <option value="silent">ظهر دون صوت</option>
                    <option value="missing">لم أره</option>
                  </select>
                </label>
              </li>)}</ol>
            </details>}
            {support.ok && <dl className="space-y-1 text-xs leading-relaxed text-slate-700" aria-label="تشخيص إشعارات الجهاز">
              <div><dt className="inline font-bold">إذن المتصفح: </dt><dd className="inline">{permission === 'granted' ? 'مسموح' : permission === 'denied' ? 'محظور' : 'لم يُمنح بعد'}</dd></div>
              <div><dt className="inline font-bold">اشتراك هذا الجهاز: </dt><dd className="inline">{deviceReadError ? 'تعذرت قراءته' : thisDevice === undefined ? 'جارٍ التحقق…' : !thisDevice ? 'غير موجود في هذا المتصفح' : !delivery ? 'تعذّر التأكد من تسجيله لدى مدار' : thisRegistered ? 'مسجّل لدى مدار' : 'موجود في المتصفح ولم يُسجّل لدى مدار'}</dd></div>
            </dl>}
            <p className="text-xs leading-relaxed text-slate-700"><strong>الإرسال التلقائي من الخادم: </strong>{delivery ? delivery.push ? 'مُفعّل' : 'متوقف' : deliveryError ? 'تعذّر التحقق' : 'جارٍ التحقق…'}</p>
            {delivery && !delivery.push && <p className="text-xs text-amber-800">قد تنجح تجربة الجهاز رغم توقف إرسال التنبيهات التلقائية. راجع مدير النظام.</p>}
            <details className="text-xs leading-relaxed text-slate-700">
              <summary className="cursor-pointer py-2 font-bold">لا تصلني التنبيهات على هذا الجهاز</summary>
              <ul className="list-disc space-y-1 ps-5">{deviceDeliveryTips(navigator.userAgent, window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true).map(tip => <li key={tip}>{tip}</li>)}</ul>
            </details>
            {permission === 'denied' && <p role="alert" className="text-xs text-rose-700">المتصفح يحظر إشعارات مدار. اسمح بها من إعدادات الموقع ثم حدّث الحالة.</p>}
            {!support.ok ? (
              <p className="text-xs text-amber-800 leading-relaxed">{support.reason}</p>
            ) : thisRegistered ? (
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={!!busy || permission !== 'granted'} onClick={() => run('test-push', testCurrentDevice, 'قبلت خدمة الدفع تجربة هذا الجهاز. هذا لا يؤكد وصوله أو صدور صوت؛ تحقق من إشعارات الجهاز.')} className="inline-flex min-h-11 items-center gap-1 text-xs font-bold px-2 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40">
                  <Send className="w-3 h-3" aria-hidden="true" /> {busy === 'test-push' ? 'جارٍ إرسال التجربة…' : 'إرسال تجربة لهذا الجهاز'}
                </button>
                <button type="button" disabled={!canEnable}
                  onClick={() => run('renew', () => enablePush(delivery!.publicKey, true), 'جُدّد تسجيل هذا الجهاز. جرّب إرسال إشعار للتأكد.')}
                  className="min-h-11 rounded-lg border border-slate-200 px-2 text-xs font-bold disabled:opacity-40">تجديد تسجيل الجهاز</button>
                <button type="button" disabled={!!busy} onClick={() => run('off', disablePush, 'أُوقفت التنبيهات على هذا الجهاز')} className="min-h-11 text-xs font-bold px-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-rose-600">
                  إيقاف
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={!canEnable || thisDevice === undefined}
                onClick={() => run('on', () => enablePush(delivery!.publicKey), 'سُجّل هذا الجهاز لدى مدار. أرسل تجربة للتحقق من الوصول.')}
                className="inline-flex items-center gap-1.5 min-h-11 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-xs font-bold"
              >
                <BellRing className="w-3.5 h-3.5" />
                {busy === 'on' ? 'جارٍ التفعيل...' : 'تفعيل التنبيهات على هذا الجهاز'}
              </button>
            )}
            <button type="button" disabled={!!busy}
              onClick={() => { setTestStatus(null); setBusy('refresh'); void loadDelivery().finally(() => setBusy('')); }}
              className="min-h-11 rounded-lg border border-slate-200 px-2 text-xs font-bold disabled:opacity-40">تحديث الحالة</button>
            <DeviceSoundHelp />
            {delivery && delivery.devices.length > 0 && (
              <ul className="space-y-1 pt-1">
                {delivery.devices.map((d) => (
                  <li key={d.endpoint} className="flex items-center justify-between gap-2 text-2xs text-slate-600">
                    <span>
                      {deviceName(d.userAgent)}
                      {d.endpoint === thisDevice ? ' (هذا الجهاز)' : ''}
                    </span>
                    <button
                      type="button"
                      aria-label={`إزالة الجهاز ${deviceName(d.userAgent)}`}
                      disabled={!!busy}
                      onClick={() => run('rm', () => apiService.removePushSubscription(d.endpoint), 'أُزيل الجهاز')}
                      className="grid size-11 place-items-center rounded hover:bg-rose-50 text-slate-600 hover:text-rose-700"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="p-3 rounded-xl border border-slate-200 space-y-2">
            <p className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
              <Mail className="w-3.5 h-3.5 text-slate-500" /> البريد الإلكتروني
            </p>
            <p className="text-2xs text-slate-600" dir="ltr">
              {delivery?.emailAddress || currentUser.email}
            </p>
            {testStatus?.key === 'test-mail' && <p role={testStatus.ok ? 'status' : 'alert'} className={`text-xs ${testStatus.ok ? 'text-emerald-800' : 'text-rose-800'}`}>{testStatus.message}</p>}
            {delivery && !delivery.email ? (
              <p className="text-2xs text-amber-700">البريد غير مهيأ على الخادم بعد؛ اطلب من مدير النظام ضبط SMTP.</p>
            ) : (
              <button type="button" disabled={!delivery || !!busy} onClick={() => run('test-mail', () => apiService.sendTestNotification('email'), 'قبل خادم البريد الرسالة التجريبية.')} className="inline-flex min-h-11 items-center gap-1 text-xs font-bold px-2 rounded-lg border border-slate-200 hover:bg-slate-50">
                <Send className="w-3 h-3" /> إرسال رسالة تجريبية
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Categories */}
      <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden" aria-label="ما يصلني">
        <div className="p-4 border-b border-slate-100">
          <h2 className="text-sm font-bold text-slate-800">ما يصلني خارج الجرس</h2>
        </div>
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="text-start p-3 font-bold">النوع</th>
              <th className="p-3 font-bold w-24">الجهاز</th>
              <th className="p-3 font-bold w-24">البريد</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visibleCategories.map((c) => (
              <tr key={c.id}>
                <td className="p-3">
                  <p className="font-bold text-slate-800">{c.name}</p>
                  <p className="text-2xs text-slate-500">{c.hint}</p>
                </td>
                {(['push', 'email'] as const).map((ch) => (
                  <td key={ch} className="p-3 text-center">
                    <label className="inline-grid size-11 place-items-center cursor-pointer"><input
                      type="checkbox"
                      className="w-4 h-4 accent-blue-600"
                      aria-label={`${c.name} — ${ch === 'push' ? 'الجهاز' : 'البريد'}`}
                      disabled={saving}
                      checked={wantsDelivery(prefs, c.id, ch)}
                      onChange={(e) => setChannel(c.id, ch, e.target.checked)}
                    /></label>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* Wires */}
      {canWires && (
        <section className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3" aria-label="تنبيهات المصادر">
          <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
            <Radio className="w-4 h-4 text-red-600" />
            المواد العاجلة وكلمات المتابعة
          </h2>
          <label className="flex min-h-11 items-center gap-2 text-xs font-bold text-slate-700">
            <input type="checkbox" className="w-4 h-4 accent-red-600" disabled={saving} checked={prefs.flashAlerts} onChange={(e) => update({ flashAlerts: e.target.checked })} />
            <Zap className="w-3.5 h-3.5 text-red-600" />
            نبّهني فور وصول مادة عاجلة من أي وكالة
          </label>
          <p className="text-xs text-slate-600">نبّهني عندما تحوي مادة وكالة إحدى هذه الكلمات أو الأسماء. يُطابق النص دون اعتبار للتشكيل والهمزات.</p>
          <WatchWordsEditor label="كلمة متابعة" words={prefs.watchWords} disabled={saving} onChange={watchWords => update({ watchWords })} />
        </section>
      )}

      {/* Quiet hours */}
      <section className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2" aria-label="ساعات الهدوء">
        <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
          <Moon className="w-4 h-4 text-indigo-600" />
          ساعات الهدوء
        </h2>
        <p className="text-xs text-slate-700">تُحسب الساعات بتوقيت المحطة. أثناء الهدوء يصلك العاجل فقط وفق إعداداتك، وتبقى التنبيهات في الجرس.</p>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span>من</span>
          <input type="time" disabled={saving} aria-label="بداية ساعات الهدوء" value={prefs.quietFrom || ''} onChange={(e) => update({ quietFrom: e.target.value })} className="min-h-11 px-2 py-1.5 rounded-lg border border-slate-200" />
          <span>إلى</span>
          <input type="time" disabled={saving} aria-label="نهاية ساعات الهدوء" value={prefs.quietTo || ''} onChange={(e) => update({ quietTo: e.target.value })} className="min-h-11 px-2 py-1.5 rounded-lg border border-slate-200" />
          {(prefs.quietFrom || prefs.quietTo) && (
            <button type="button" disabled={saving} onClick={() => update({ quietFrom: '', quietTo: '' })} className="min-h-11 px-2 text-xs text-slate-600 underline">
              بلا ساعات هدوء
            </button>
          )}
        </div>
        <label className="block text-xs font-bold text-slate-700">
          تنبيهات الجهاز خلال ساعات الهدوء
          <select value={prefs.quietPushMode ?? 'skip'} disabled={saving || !hasQuietHours} aria-describedby="quiet-device-help"
            onChange={e => update({ quietPushMode: e.target.value === 'digest' ? 'digest' : 'skip' })}
            className="mt-1 block min-h-11 w-full max-w-sm rounded-lg border border-slate-300 bg-white px-2 font-normal disabled:opacity-60">
            <option value="skip">لا ترسل تنبيهات عادية بعد الهدوء (افتراضي)</option>
            <option value="digest">أرسل ملخصًا واحدًا بعد الهدوء</option>
          </select>
        </label>
        <p id="quiet-device-help" className="text-xs leading-relaxed text-slate-700">
          {!hasQuietHours && 'اضبط وقتَي بداية ونهاية مختلفَين لتفعيل الخيار. '}
          الملخص يعرض عدد التنبيهات العادية المؤهلة التي لم تقرأها، دون عرض نصوصها. لا يؤثر الخيار على البريد أو سجل الجرس.
        </p>
      </section>

      {dirty && (
        <div role="region" aria-label="حفظ التغييرات" className="theme-fixed sticky bottom-4 z-30 flex items-center justify-between gap-3 p-3 rounded-2xl bg-slate-900 text-white shadow-xl">
          <span role="status" className="text-xs font-bold">{saving ? 'بانتظار تأكيد الخادم' : 'لديك تغييرات لم تُحفظ بعد'}</span>
          <button type="button" disabled={saving} onClick={() => void save()} className="inline-flex min-h-11 items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold">
            <Save className="w-4 h-4" /> حفظ
          </button>
        </div>
      )}
    </div>
  );
};

export default NotificationSettingsView;
