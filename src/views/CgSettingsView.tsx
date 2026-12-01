import { useState } from 'react';
import { cgEndpointOrigin } from '../shared/cgEndpoint';
import { CgError, cgButton, cgInput, cgPanel, cgPrimary, cgRow } from '../components/cg/CgControls';
import { bridgePath, cgCommand, cgModules, defaultCgWorkCounting, type CgIndex, type CgSettings, useCgCommand, useCgQuery } from '../components/cg/cgApi';

export function CgSettingsView() {
  const index = useCgQuery<CgIndex>('/api/v1/cg');
  const [selected, setSelected] = useState('');
  const station = index.data?.stations.find(item => item.id === selected) ?? index.data?.stations[0];
  return <section className={cgPanel}>
    <header className="space-y-1">
      <h1 className="strap text-xl font-bold text-slate-900">إعدادات جسر الجرافيك</h1>
      <p className="text-sm text-slate-600">اضبط الاتصال والوحدات وأوامر البث لكل محطة.</p>
    </header>
    {index.error && <div className={cgRow}><CgError error={index.error} /><button type="button" className={cgButton} onClick={() => void index.refresh()}>إعادة المحاولة</button></div>}
    {index.pending && <p role="status">جارٍ تحميل المحطات…</p>}
    {index.data?.canConfigure && station ? <>
      <label className="grid max-w-sm gap-1 text-sm font-semibold">المحطة
        <select className={cgInput} value={station.id} onChange={event => setSelected(event.target.value)}>
          {index.data.stations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <CgStationSettings key={station.id} stationId={station.id} />
    </> : index.data?.canConfigure ? (
      <p className="text-sm text-slate-600">لا توجد محطات مضافة بعد. أضف محطة من إعدادات النظام أولاً.</p>
    ) : index.data && <p className="text-sm text-slate-600">إعدادات الجسر متاحة لمسؤولي النظام.</p>}
  </section>;
}

function CgStationSettings({ stationId }: { stationId: string }) {
  const settings = useCgQuery<CgSettings>(bridgePath(stationId, '/settings'));
  return <>{settings.error && <div className={cgRow}><CgError error={settings.error} /><button type="button" className={cgButton} onClick={() => void settings.refresh()}>إعادة المحاولة</button></div>}
    {settings.pending && <p role="status">جارٍ تحميل إعدادات المحطة…</p>}
    {settings.data && <CgStationSettingsForm stationId={stationId} initial={settings.data} />}
  </>;
}

function CgStationSettingsForm({ stationId, initial }: { stationId: string; initial: CgSettings }) {
  const [settings, setSettings] = useState(initial);
  const [savedOrigin, setSavedOrigin] = useState(initial.url);
  const originChanged = cgEndpointOrigin(settings.url) !== savedOrigin;
  const [savedThreshold, setSavedThreshold] = useState((initial.workCounting ?? defaultCgWorkCounting).urgentThreshold);
  const [token, setToken] = useState('');
  const counting = settings.workCounting ?? defaultCgWorkCounting;
  const [message, setMessage] = useState('');
  const command = useCgCommand();
  const save = () => command.run(async () => {
    setMessage('');
    const saved = await cgCommand<CgSettings>(stationId, '/settings', {
      url: settings.url, allowAir: settings.allowAir, modules: settings.modules, workCounting: counting, ...(token.trim() ? { token: token.trim() } : {}),
    }, 'PUT');
    setSettings(saved);
    setSavedOrigin(saved.url);
    setSavedThreshold((saved.workCounting ?? defaultCgWorkCounting).urgentThreshold);
    setToken('');
    setMessage('حُفظت إعدادات المحطة.');
  });
  const test = () => command.run(async () => {
    setMessage('');
    await cgCommand(stationId, '/test');
    setMessage('استجاب جسر الجرافيك لاختبار الاتصال.');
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
    <div className={cgRow}>
      <button type="submit" className={cgPrimary} disabled={command.busy}>حفظ الإعدادات</button>
      <button type="button" className={cgButton} disabled={command.busy || !settings.hasToken} onClick={() => void test()}>اختبار الاتصال المحفوظ</button>
    </div>
  </form>;
}
