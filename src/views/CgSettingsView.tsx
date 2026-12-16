import { useCallback, useEffect, useState } from 'react';
import { useSettingsFormGuard } from '../hooks/useSettingsFormGuard';
import { FormSaveBar } from '../components/common/FormSaveBar';
import { confirmDialog } from '../services/dialogs';
import { cgEndpointOrigin } from '../shared/cgEndpoint';
import { CgError, cgButton, cgInput, cgPanel, cgPrimary, cgRow } from '../components/cg/CgControls';
import { bridgePath, cgCommand, cgModules, defaultCgWorkCounting, type CgIndex, type CgSettings, useCgCommand, useCgQuery } from '../components/cg/cgApi';

export function CgSettingsView() {
  const index = useCgQuery<CgIndex>('/api/v1/cg');
  const [selected, setSelected] = useState('');
  const [editing, setEditing] = useState({ dirty: false, busy: false });
  const onEdit = useCallback((dirty: boolean, busy: boolean) => setEditing({ dirty, busy }), []);
  const selectStation = async (id: string) => {
    if (editing.busy) return;
    if (editing.dirty && !await confirmDialog({
      title: 'إعدادات محطة غير محفوظة', message: 'هل تريد تجاهل هذه التغييرات والانتقال إلى محطة أخرى؟',
      confirmLabel: 'تجاهل التغييرات',
    })) return;
    setEditing({ dirty: false, busy: false });
    setSelected(id);
  };
  const station = index.data?.stations.find(item => item.id === selected) ?? index.data?.stations[0];
  return <section className={cgPanel}>
    <header className="space-y-1">
      <h2 className="text-lg font-bold text-slate-900">إعدادات جسر الجرافيك</h2>
      <p className="text-sm text-slate-600">اضبط الاتصال والوحدات وأوامر البث لكل محطة.</p>
    </header>
    {index.error && <div className={cgRow}><CgError error={index.error} /><button type="button" className={cgButton} onClick={() => void index.refresh()}>إعادة المحاولة</button></div>}
    {index.pending && <p role="status">جارٍ تحميل المحطات…</p>}
    {index.data?.canConfigure && station ? <>
      <label className="grid max-w-sm gap-1 text-sm font-semibold">المحطة
        <select className={cgInput} value={station.id} disabled={editing.busy} onChange={event => void selectStation(event.target.value)}>
          {index.data.stations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <CgStationSettings key={station.id} stationId={station.id} onEdit={onEdit} subject={index.data.externalSubject} />
    </> : index.data && <p className="text-sm text-slate-600">{index.data.canConfigure ? 'لا توجد محطات متاحة للربط. أضف محطة من إعدادات المحطات.' : 'إعدادات الجسر متاحة لمسؤولي النظام.'}</p>}
  </section>;
}

type EditState = (dirty: boolean, busy: boolean) => void;
function CgStationSettings({ stationId, onEdit, subject }: { stationId: string; onEdit: EditState; subject?: string }) {
  const settings = useCgQuery<CgSettings>(bridgePath(stationId, '/settings'));
  return <>{settings.error && <div className={cgRow}><CgError error={settings.error} /><button type="button" className={cgButton} onClick={() => void settings.refresh()}>إعادة المحاولة</button></div>}
    {settings.pending && <p role="status">جارٍ تحميل إعدادات المحطة…</p>}
    {settings.data && <CgStationSettingsForm stationId={stationId} initial={settings.data} onEdit={onEdit} subject={subject} />}
  </>;
}

function CgStationSettingsForm({ stationId, initial, onEdit, subject }: {
  stationId: string; initial: CgSettings; onEdit: EditState; subject?: string;
}) {
  const [settings, setSettings] = useState(initial);
  const [baseline, setBaseline] = useState(initial);
  const [savedOrigin, setSavedOrigin] = useState(initial.url);
  const originChanged = cgEndpointOrigin(settings.url) !== savedOrigin;
  const [savedThreshold, setSavedThreshold] = useState((initial.workCounting ?? defaultCgWorkCounting).urgentThreshold);
  const [token, setToken] = useState('');
  const counting = settings.workCounting ?? defaultCgWorkCounting;
  const [message, setMessage] = useState('');
  const command = useCgCommand();
  const dirty = !!token.trim() || JSON.stringify(settings) !== JSON.stringify(baseline);
  useEffect(() => onEdit(dirty, command.busy), [dirty, command.busy, onEdit]);
  useSettingsFormGuard(dirty, command.busy);

  function discard() {
    setSettings(baseline);
    setToken('');
    setMessage('');
    command.clearError();
  }
  const save = () => command.run(async () => {
    setMessage('');
    const saved = await cgCommand<CgSettings>(stationId, '/settings', {
      url: settings.url, allowAir: settings.allowAir, modules: settings.modules, workCounting: counting,
      ...(settings.identityMode && { identityMode: settings.identityMode, captureEnabled: settings.captureEnabled === true }),
      ...(token.trim() ? { token: token.trim() } : {}),
    }, 'PUT');
    setSettings(saved);
    setBaseline(saved);
    setSavedOrigin(saved.url);
    setSavedThreshold((saved.workCounting ?? defaultCgWorkCounting).urgentThreshold);
    setToken('');
    setMessage('حُفظت إعدادات المحطة.');
  });
  const test = (proposed = false) => command.run(async () => {
    setMessage('');
    const label = proposed ? 'الاتصال المقترح' : 'الاتصال المحفوظ';
    try {
      await cgCommand(stationId, proposed ? '/test-proposed' : '/test', proposed ? {
        url: settings.url, identityMode: settings.identityMode, modules: settings.modules, allowAir: false,
        ...(token.trim() && { token: token.trim() }),
      } : undefined);
      setMessage('نجح اختبار ' + label + ' · ' + (proposed ? cgEndpointOrigin(settings.url) : baseline.url));
    } catch (error) {
      throw new Error('فشل اختبار ' + label + '. ' + (error instanceof Error ? error.message : 'راجع الإعدادات.'));
    }
  });
  return <form className="space-y-4 border-t border-slate-200 pt-4" onSubmit={event => { event.preventDefault(); void save(); }}>
    <div className="grid gap-3 md:grid-cols-2">
      <label className="grid gap-1 text-sm font-semibold">عنوان الجسر عبر HTTPS
        <input className={cgInput} type="url" dir="ltr" required placeholder="https://bridge.example.com" value={settings.url} onChange={event => setSettings({ ...settings, url: event.target.value })} />
        <span className="text-xs font-normal text-slate-600">يمكن لصق عنوان الموقع أو رابط API الأساسي للتكامل.</span>
      </label>
      <label className="grid gap-1 text-sm font-semibold">رمز API
        <input className={cgInput} type="password" dir="ltr" autoComplete="new-password" minLength={64} maxLength={64} pattern="[a-fA-F0-9]{64}" value={token} required={!settings.hasToken || originChanged} placeholder={originChanged ? 'أدخل رمز الربط للعنوان الجديد' : settings.hasToken ? 'محفوظ، اتركه فارغًا للإبقاء عليه' : 'أدخل رمز الربط'} onChange={event => setToken(event.target.value)} />
      </label>
    </div>
    <fieldset className="space-y-3 border-t border-slate-200 pt-4">
      <legend className="text-sm font-bold">حساب مشغّل الجسر</legend>
      <label className="grid max-w-md gap-1 text-sm font-semibold">طريقة ربط المشغّلين
        <select className={cgInput} value={settings.identityMode ?? 'service'} onChange={event => setSettings({
          ...settings, identityMode: event.target.value === 'linked' ? 'linked' : 'service',
        })}>
          <option value="service">مفتاح خدمة المحطة</option>
          <option value="linked">حساب مشغّل مرتبط لكل مستخدم</option>
        </select>
      </label>
      {settings.identityMode === 'linked' ? <>
        <p className="text-sm text-slate-600">في جسر Cinegy 9.1.29 أو أحدث، اربط معرّف كل مستخدم بحساب مشغّل ضمن «الحسابات ← مفاتيح API ← الحسابات المرتبطة».</p>
        {subject && <p className="text-sm text-slate-600">معرّف حسابك في الربط <code dir="ltr" className="select-all break-all rounded bg-slate-100 px-1.5 py-0.5 text-slate-800">{subject}</code></p>}
      </> : <p className="text-sm text-slate-600">ينفّذ الجسر الطلبات بمفتاح خدمة المحطة. يبقى الوصول إلى اللقطة محصورًا بالحساب الذي طلبها في مدار.</p>}
      <label className="flex min-h-11 items-center gap-2 text-sm font-semibold">
        <input type="checkbox" checked={settings.captureEnabled === true}
          onChange={event => setSettings({ ...settings, captureEnabled: event.target.checked })} />
        إتاحة التقاط صورة من خرج البث للمخوّلين
      </label>
      <p className="text-xs text-slate-600">يتطلب الالتقاط جسر Cinegy 9.1.29 أو أحدث ومفتاح تكامل يملك صلاحية التقاط خرج البث.</p>
    </fieldset>
    <fieldset className="space-y-2">
      <legend className="text-sm font-bold">الوحدات المتاحة</legend>
      <div className={cgRow}>{cgModules.map(item => <label key={item.id} className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm">
        <input type="checkbox" checked={settings.modules.includes(item.id)} onChange={() => setSettings({
          ...settings, modules: settings.modules.includes(item.id) ? settings.modules.filter(id => id !== item.id) : [...settings.modules, item.id],
        })} />{item.label}
      </label>)}</div>
    </fieldset>
    <label className="flex min-h-11 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={settings.allowAir} onChange={event => setSettings({ ...settings, allowAir: event.target.checked })} />إتاحة أوامر البث للمستخدمين المخوّلين</label>
    <fieldset className="space-y-3 border-t border-slate-200 pt-4">
      <legend className="text-sm font-bold">احتساب مهام غرفة الأخبار</legend>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="grid gap-1 text-sm font-semibold">طريقة الاحتساب
          <select className={cgInput} value={counting.mode} onChange={event => setSettings({ ...settings,
            workCounting: { ...counting, mode: event.target.value === 'manual' ? 'manual' : 'automatic',
              urgentThreshold: Number.isInteger(counting.urgentThreshold) && counting.urgentThreshold >= 1 && counting.urgentThreshold <= 100
                ? counting.urgentThreshold : savedThreshold },
          })}>
            <option value="automatic">تسجيل الإنجاز تلقائيًا</option><option value="manual">مراجعة مدير القسم قبل الاحتساب</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm font-semibold">الحد الأدنى للعواجل المختلفة المؤكدة
          <input className={cgInput} type="number" min={1} max={100} step={1} required disabled={counting.mode === 'manual'} value={Number.isFinite(counting.urgentThreshold) ? counting.urgentThreshold : ''}
            onChange={event => setSettings({ ...settings, workCounting: { ...counting, urgentThreshold: event.target.valueAsNumber } })} />
        </label>
      </div>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={counting.tickerCounts}
        onChange={event => setSettings({ ...settings, workCounting: { ...counting, tickerCounts: event.target.checked } })} />احتساب تعديل الشريط أو نشره</label>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={counting.bulletinCounts !== false}
        onChange={event => setSettings({ ...settings, workCounting: { ...counting, bulletinCounts: event.target.checked } })} />احتساب إعداد كل موجز مرة يوميًا</label>
      <p className="text-sm text-slate-600">{counting.mode === 'manual' ? 'تُحال الأعمال المؤكدة إلى مدير القسم للمراجعة. يظهر للشريط سجل يومي مستقل، ويظهر سجل مستقل لكل موجز.' : 'يُسجّل العاجل عند بلوغ الحد اليومي، والشريط في مهمة يومية مستقلة، وكل موجز في مهمة مستقلة مرة في اليوم.'}</p>
    </fieldset>
    <CgError error={command.error} />
    {message && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">{message}</p>}
    <FormSaveBar status={command.busy ? 'جارٍ تنفيذ الإجراء…' : dirty ? 'تعديلات بانتظار الحفظ' : undefined}>
      <button type="submit" className={cgPrimary} disabled={command.busy || !dirty}>حفظ الإعدادات</button>
      <button type="button" className={cgButton} disabled={command.busy || !dirty} onClick={discard}>إلغاء التغييرات</button>
      <button type="button" className={cgButton} disabled={command.busy || !settings.hasToken} onClick={() => void test()}>اختبار الاتصال المحفوظ</button>
      <button type="button" className={cgButton} disabled={command.busy || !dirty || !settings.url || (originChanged && !token.trim())}
        onClick={() => void test(true)}>اختبار المقترح دون حفظ</button>
    </FormSaveBar>
  </form>;
}
