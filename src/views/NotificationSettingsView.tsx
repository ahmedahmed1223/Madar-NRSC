import React, { useEffect, useState } from 'react';
import { BellRing, Mail, Moon, Newspaper, Plus, Radio, Save, Send, Smartphone, Trash2, X, Zap } from 'lucide-react';
import type { User } from '../types';
import { apiService } from '../services/api';
import { notify } from '../services/notify';
import { confirmSaved } from '../services/confirmSave';
import { currentPushSubscription, disablePush, enablePush, pushSupport } from '../services/push';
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
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return `${os}${browser ? ` — ${browser}` : ''}`;
};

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
  const [prefs, setPrefs] = useState<NotificationPrefs>(() => apiService.getMyNotificationPrefs());
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [deliveryError, setDeliveryError] = useState('');
  const [thisDevice, setThisDevice] = useState<string | null>(null);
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
    try {
      setDelivery(await apiService.getDeliveryStatus());
      setDeliveryError('');
    } catch (err: any) {
      setDeliveryError(err?.message || 'تعذر قراءة حالة التنبيهات');
    }
    const sub = await currentPushSubscription().catch(() => null);
    setThisDevice(sub?.endpoint || null);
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

  return (
    <div className="space-y-5 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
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
            {support.ok && Notification.permission === 'denied' &&
              <p role="alert" className="text-xs text-rose-700">المتصفح يحظر إشعارات مدار. اسمح بها في إعدادات الموقع، ثم جدّد تسجيل الجهاز.</p>}
            {!support.ok ? (
              <p className="text-2xs text-amber-700 leading-relaxed">{support.reason}</p>
            ) : thisRegistered ? (
              <div className="flex flex-wrap gap-2">
                <span className="text-2xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2 py-1">مفعّلة على هذا الجهاز</span>
                <button type="button" disabled={!!busy} onClick={() => run('test-push', () => apiService.sendTestNotification('push'), 'قبلت خدمة الدفع إرسال التجربة إلى جهاز مسجل واحد على الأقل.')} className="inline-flex min-h-11 items-center gap-1 text-xs font-bold px-2 rounded-lg border border-slate-200 hover:bg-slate-50">
                  <Send className="w-3 h-3" aria-hidden="true" /> تجربة الدفع لأجهزتي
                </button>
                <button type="button" disabled={!delivery || !!busy}
                  onClick={() => run('renew', () => enablePush(delivery!.publicKey, true), 'جُدّد تسجيل هذا الجهاز. جرّب إرسال إشعار للتأكد.')}
                  className="min-h-11 rounded-lg border border-slate-200 px-2 text-xs font-bold">تجديد تسجيل الجهاز</button>
                <button type="button" disabled={!!busy} onClick={() => run('off', disablePush, 'أُوقفت التنبيهات على هذا الجهاز')} className="min-h-11 text-xs font-bold px-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-rose-600">
                  إيقاف
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={!delivery || !!busy}
                onClick={() => run('on', () => enablePush(delivery!.publicKey), 'فُعّلت التنبيهات على هذا الجهاز')}
                className="inline-flex items-center gap-1.5 min-h-11 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-xs font-bold"
              >
                <BellRing className="w-3.5 h-3.5" />
                {busy === 'on' ? 'جارٍ التفعيل...' : 'تفعيل التنبيهات على هذا الجهاز'}
              </button>
            )}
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
        <p className="text-2xs text-slate-500">لا يصلك بريد أو تنبيه جهاز في هذه الساعات (بتوقيت المحطة المضبوط في الإعدادات) إلا للعاجل؛ يبقى كل شيء في الجرس.</p>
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
