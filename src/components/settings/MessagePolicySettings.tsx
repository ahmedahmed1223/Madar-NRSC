import { useState, type FormEvent } from 'react';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { SINGLETON_ID } from '../../shared/collections';
import { DEFAULT_MESSAGE_CHANGE_MINUTES, MAX_MESSAGE_CHANGE_MINUTES, isMessageChangeMinutes, messageChangeMinutes } from '../../shared/chat';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { FormSaveBar } from '../common/FormSaveBar';

const savedMinutes = () => messageChangeMinutes(apiService.getSettings().messageChangeMinutes);

export function MessagePolicySettings() {
  const [baseline, setBaseline] = useState(savedMinutes);
  const [value, setValue] = useState(() => String(savedMinutes()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const dirty = value !== String(baseline);
  const discard = () => { setValue(String(baseline)); setError(''); setSaved(false); };
  useSettingsFormGuard(dirty, busy, discard);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !dirty) return;
    const minutes = value.trim() ? Number(value) : NaN;
    if (!isMessageChangeMinutes(minutes)) {
      setError('أدخل عددًا صحيحًا بين 0 و1440 دقيقة.');
      return;
    }
    setBusy(true); setError(''); setSaved(false);
    try {
      const latest = savedMinutes();
      if (latest !== baseline) {
        setBaseline(latest);
        throw new Error('غيّر زميل السياسة. القيمة المحفوظة الآن ' + latest + ' دقيقة. راجعها ثم أعد الحفظ.');
      }
      apiService.saveSettings({ messageChangeMinutes: minutes });
      const result = await dataStore.awaitWrite('settings', SINGLETON_ID);
      if (!result.ok) throw new Error(result.message || 'لم يؤكد الخادم حفظ سياسة المراسلات.');
      setBaseline(minutes); setValue(String(minutes)); setSaved(true);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذّر حفظ سياسة المراسلات.'); }
    finally { setBusy(false); }
  }

  return <form onSubmit={save} aria-labelledby="message-policy-title" className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
    <h2 id="message-policy-title" className="text-base font-bold text-slate-900">سياسة المراسلات</h2>
    <div className="my-4 max-w-sm space-y-1.5">
      <label htmlFor="message-change-minutes" className="block text-sm font-semibold">مهلة تعديل أو حذف الرسالة بعد الإرسال</label>
      <div className="flex items-center gap-2">
        <input id="message-change-minutes" type="number" min={0} max={MAX_MESSAGE_CHANGE_MINUTES} step={1} inputMode="numeric" required
          aria-describedby="message-change-hint" value={value} disabled={busy}
          onChange={event => { setValue(event.target.value); setError(''); setSaved(false); }}
          className="min-h-11 w-28 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900" />
        <span className="text-sm text-slate-700">دقيقة</span>
      </div>
      <p id="message-change-hint" className="text-xs text-slate-600">الافتراضي {DEFAULT_MESSAGE_CHANGE_MINUTES} دقيقة. استخدم 0 لتعطيل التعديل والحذف. المهلة تخصّ المرسل وتُحتسب من وقت الإرسال.</p>
    </div>
    {error && <p role="alert" className="mb-2 text-sm text-rose-800">{error}</p>}
    <FormSaveBar className="workspace-actions max-sm:pe-10 max-sm:[&_button]:px-2 max-sm:[&_button]:text-xs" saving={busy} status={saved ? 'حُفظت سياسة المراسلات' : undefined}>
      <button type="submit" disabled={!dirty || busy} className="min-h-11 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white disabled:opacity-60">حفظ سياسة المراسلات</button>
      <button type="button" disabled={!dirty || busy} onClick={discard}
        className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold disabled:opacity-50">إلغاء التغييرات</button>
    </FormSaveBar>
  </form>;
}
