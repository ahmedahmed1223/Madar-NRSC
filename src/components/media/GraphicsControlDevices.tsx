import { useEffect, useId, useRef, useState } from 'react';
import { CalendarDays, Copy, Link2, Monitor, RefreshCw, Unlink } from 'lucide-react';
import type { Bulletin, BulletinStory } from '../../shared/bulletins';
import type { User } from '../../types';
import { apiService } from '../../services/api';
import { authClient } from '../../services/authClient';
import { ApiError } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { assignGraphicsDevice, canManageGraphicsDevices, deviceTransportAllowed, listGraphicsDevices,
  registerGraphicsDevice, revokeGraphicsDevice, setGraphicsCatalogAccess, setStudioAccess, type GraphicsDevice } from '../../services/graphicsControlDevices';
import { readOgrafPreview } from '../bulletins/OgrafReadinessPanel';
import { rundownTimingIssue, selectOgrafStories } from '../bulletins/ografRundownReadiness';
import { Badge } from '../common/Badge';
import { action, control, primary, surface } from '../monitorRoom/styles';

type Props = { user?: User; bulletin?: Bulletin; stories?: BulletinStory[] };
const label = 'grid min-w-0 grid-cols-1 gap-1 font-semibold text-slate-800';
const input = control + ' block max-w-full truncate font-normal';
const hint = 'text-xs leading-5 text-slate-600';
const warning = 'rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900';
const modeLabel = { lan: 'الشبكة المحلية', internet: 'الإنترنت' };

export function GraphicsControlDevices(props: Props) {
  const user = props.user ?? (authClient.getSession() ? apiService.getCurrentUser() : undefined);
  if (!user || !canManageGraphicsDevices(user)) return null;
  return <Devices key={JSON.stringify([user.id, user.stationId, user.departmentId])} {...props} />;
}

function StudioAccess({ device, disabled, onSave }: {
  device: GraphicsDevice; disabled: boolean; onSave: (prompter: boolean, ograf: boolean) => void;
}) {
  const [prompter, setPrompter] = useState(!!device.allowPrompter);
  const [ograf, setOgraf] = useState(!!device.allowOgraf);
  const changed = prompter !== !!device.allowPrompter || ograf !== !!device.allowOgraf;
  return <fieldset disabled={disabled} className="min-w-0 space-y-2 rounded-xl border border-slate-200 bg-slate-50 px-3 pb-3">
    <legend className="px-1 font-bold">صلاحيات قراءة جهاز الاستديو</legend>
    <p className={hint}>تستخدم الأداتان البصمة نفسها من <bdi dir="ltr">MadarGraphics.exe</bdi>. اختر أداة واحدة أو كلتيهما دون تغيير تصفّح قوائم الجرافيك.</p>
    <div className="grid min-w-0 gap-2 @md:grid-cols-2">
      <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
        <input type="checkbox" className="size-4 shrink-0" aria-label="ملقّن مدار" checked={prompter}
          onChange={event => setPrompter(event.target.checked)} />
        <span><b className="block">ملقّن مدار</b><span className={hint}>قراءة النصوص المعتمدة</span></span>
      </label>
      <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
        <input type="checkbox" className="size-4 shrink-0" aria-label="كنترول OGraf" checked={ograf}
          onChange={event => setOgraf(event.target.checked)} />
        <span><b className="block">كنترول <bdi>OGraf</bdi></b><span className={hint}>قراءة قوائم الجرافيك المعتمد</span></span>
      </label>
    </div>
    <p className={hint}>لا تمنح هذه الخيارات صلاحية التحرير أو البث. يحرّر الموظفون المواد بحساباتهم المعتادة.</p>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={action} disabled={!changed} onClick={() => onSave(prompter, ograf)}>حفظ صلاحيات الجهاز</button>
      {changed && <span className="text-xs font-bold text-amber-800">تغييرات لم تُحفظ</span>}
    </div>
  </fieldset>;
}

function Devices({ bulletin, stories }: Props) {
  const [items, setItems] = useState<GraphicsDevice[]>([]);
  const [id, setId] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [fingerprint, setFingerprint] = useState('');
  const fingerprintHint = useId();
  const validPrint = /^[0-9a-f]{64}$/.test(fingerprint);
  const [mode, setMode] = useState<GraphicsDevice['mode']>('lan');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pending = useRef<AbortController | null>(null);
  const currentBulletin = useRef(bulletin?.id);
  currentBulletin.current = bulletin?.id;
  const selected = items.find(item => item.id === id);
  const approved = bulletin && stories ? selectOgrafStories(bulletin, stories) : [];
  const timing = rundownTimingIssue(approved);
  const secure = typeof window !== 'undefined' && deviceTransportAllowed('lan');

  async function run(task: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true); setError(''); setNotice('');
    try { await task(request.signal); }
    catch (e) {
      if (request.signal.aborted) return;
      if (e instanceof ApiError && [401, 403, 404, 409].includes(e.status)) {
        setItems([]); setId(''); setAdding(false);
      }
      setError(e instanceof Error && /^[\u0600-\u06ff]/.test(e.message) ? e.message
        : 'تعذّر التحقّق من حالة الجهاز. حدّث قائمة الأجهزة قبل إعادة المحاولة.');
    } finally {
      if (pending.current === request) { pending.current = null; setBusy(false); }
    }
  }
  const refresh = () => run(async signal => {
    const devices = await listGraphicsDevices(signal);
    signal.throwIfAborted();
    setItems(devices);
    setId(devices.some(d => d.id === id) ? id : devices.length === 1 ? devices[0].id : '');
    if (!devices.length) setAdding(true);
  });
  useEffect(() => {
    if (secure) void refresh();
    return () => { pending.current?.abort(); pending.current = null; };
  }, [secure]);
  useEffect(() => {
    if (!secure || !id || adding || busy) return;
    const poll = new AbortController();
    let reading = false;
    const interval = window.setInterval(async () => {
      if (reading || document.hidden || pending.current || poll.signal.aborted) return;
      reading = true;
      try {
        const devices = await listGraphicsDevices(poll.signal);
        if (poll.signal.aborted || pending.current) return;
        setItems(devices);
        if (!devices.some(d => d.id === id)) setId('');
      } catch (e) {
        if (poll.signal.aborted || pending.current) return;
        if (e instanceof ApiError && [401,403,404].includes(e.status)) { setItems([]); setId(''); }
        else setItems(old => old.map(d => ({ ...d, connected: undefined, state: undefined })));
      } finally { reading = false; }
    }, 15000);
    return () => { poll.abort(); window.clearInterval(interval); };
  }, [secure, id, adding, busy]);

  const register = () => run(async signal => {
    const device = await registerGraphicsDevice({ name, mode, fingerprint }, signal);
    signal.throwIfAborted();
    setItems(old => [device, ...old.filter(d => d.id !== device.id)]);
    setId(device.id); setAdding(false); setName(''); setFingerprint('');
    setNotice('سُجّل الجهاز. تحقّق من آخر اتصال بعد تشغيله.');
  });
  const toggleCatalog = (device: GraphicsDevice) => run(async signal => {
    const enable = !device.allowCatalog;
    const label = enable ? 'السماح بالتصفّح' : 'إيقاف التصفّح';
    if (!await confirmDialog({ title: label + ' · ' + device.name, confirmLabel: label, focusCancel: true,
      message: enable
        ? 'سيتمكّن المشغّل من اختيار جرافيك النشرات والحلقات الجاهزة حسب التاريخ ضمن صلاحياتك في هذه المحطة. تظلّ النشرة المعيّنة كما هي، ولا يمنح التصفّح صلاحية البث.'
        : 'ستتوقّف قراءة القوائم المختارة من الجهاز عند المزامنة التالية. يبقى تعيين النشرة والملفات المحفوظة محليًا دون تغيير.' })) return;
    signal.throwIfAborted();
    const updated = await setGraphicsCatalogAccess(device, enable, signal);
    signal.throwIfAborted();
    setItems(old => old.map(d => d.id === updated.id ? updated : d));
    setNotice(enable ? 'يمكن الآن اختيار نشرة أو حلقة من جهاز الكنترول.' : 'أُوقف تصفّح القوائم من الجهاز.');
  });
  const changeStudio = (device: GraphicsDevice, prompter: boolean, ograf: boolean) => run(async signal => {
    const grants = 'ملقّن مدار ' + (prompter ? 'مفعّل' : 'متوقّف') + '، وكنترول OGraf ' + (ograf ? 'مفعّل' : 'متوقّف');
    if (!await confirmDialog({ title: 'تأكيد صلاحيات القراءة · ' + device.name, confirmLabel: 'تأكيد الصلاحيات', focusCancel: true,
      message: 'للجهاز ذي البصمة المنتهية بـ ' + device.fingerprint.slice(-8) + '، ستكون الصلاحيات بعد الحفظ كما يلي. ' +
        grants + '. يبقى تصفّح قوائم الجرافيك وتعيين النشرة كما هما. لا يمنح هذا التغيير صلاحية تحرير أو بث.' })) return;
    signal.throwIfAborted();
    const updated = await setStudioAccess(device, prompter, ograf, signal);
    signal.throwIfAborted();
    setItems(old => old.map(d => d.id === updated.id ? updated : d));
    setNotice('حُفظت صلاحيات الجهاز · ' + grants + '.');
  });
  const change = (device: GraphicsDevice, action: 'assign' | 'detach' | 'revoke') => run(async signal => {
    const assign = action === 'assign';
    const preview = assign && bulletin && stories ? await readOgrafPreview(bulletin, stories, signal) : undefined;
    if (assign && (!preview || preview.external)) throw new Error('يتطلّب الجهاز نشرة بقوالب مدار الأصلية المعتمدة.');
    const stale = () => preview && (preview.changed() || currentBulletin.current !== bulletin?.id);
    if (stale()) throw new Error('تغيّرت النشرة. أعد اختيارها قبل التعيين.');
    const previous = device.bulletinTitle || 'النشرة الحالية';
    const label = assign ? (device.bulletinId ? 'استبدال النشرة' : 'تعيين النشرة') :
      action === 'detach' ? 'فك تعيين النشرة' : 'إلغاء ربط الجهاز';
    const message = assign
      ? 'سيتابع الجهاز جرافيك «' + bulletin!.title + '» المعتمد' + (device.bulletinId ? ' بدل «' + previous + '»' : '') +
        '. يراجع المشغّل التحديثات قبل تطبيقها.'
      : action === 'detach' ? 'ستتوقف متابعة «' + previous + '» ويبقى الجهاز مرتبطًا بمدار.'
        : 'سيتوقّف وصول الجهاز إلى التحديثات. ستحتاج إلى تسجيله من جديد لاستخدامه.';
    if (!await confirmDialog({ title: label + ' · ' + device.name, message,
      confirmLabel: label, focusCancel: true, danger: !assign })) return;
    signal.throwIfAborted();
    if (stale()) throw new Error('تغيّرت النشرة أثناء التأكيد. أعد التحقّق من الترتيب.');
    if (action === 'revoke') {
      await revokeGraphicsDevice(device, signal);
      signal.throwIfAborted();
      setItems(old => old.filter(d => d.id !== device.id)); setId('');
      setNotice('أُلغي ربط الجهاز بمدار.');
    } else {
      const updated = await assignGraphicsDevice(device, preview?.selection ?? null, signal);
      signal.throwIfAborted();
      setItems(old => old.map(d => d.id === updated.id ? updated : d));
      setNotice(assign ? 'عُيّنت النشرة للجهاز. راجع الاستلام على المشغّل.' : 'فُكّ تعيين النشرة.');
    }
  });
  return <section dir="rtl" aria-label="أجهزة كنترول الجرافيك" aria-busy={busy}
    className={surface + ' midone-work-surface @container min-w-0 space-y-3 p-3 text-start text-sm leading-6 [overflow-wrap:anywhere]'}>
    <header className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-2">
      <div className="min-w-0 grow basis-72">
        <h3 className="flex items-center gap-2 text-base font-bold">
          <Monitor size={18} className="shrink-0 text-blue-700" aria-hidden />أجهزة كنترول الجرافيك
        </h3>
        {secure && <p className={hint + ' mt-1'}>هذه أجهزة حسابك في المحطة والقسم الحاليين. يستمر الربط دون تجديد رمز التسليم.</p>}
      </div>
      {secure && <div className="flex w-full min-w-0 flex-wrap gap-2 @xl:w-auto">
        <button type="button" className={action + ' grow @xl:grow-0'} disabled={busy} onClick={() => void refresh()}>
          <RefreshCw size={16} aria-hidden />تحديث الأجهزة</button>
        {!adding && <button type="button" className={action + ' grow @xl:grow-0'} disabled={busy} onClick={() => setAdding(true)}>
          <Link2 size={16} aria-hidden />ربط جهاز جديد</button>}
      </div>}
    </header>
    {!secure && <p className={warning}>افتح مدار عبر HTTPS لإدارة الأجهزة. يقتصر HTTP على الجهاز نفسه في وضع الشبكة المحلية.</p>}
    {adding && <fieldset disabled={busy} className="min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-3 @2xl:p-4">
      <legend className="px-1.5 font-bold">ربط دائم دون رمز مؤقت</legend>
      <div className="flex min-w-0 flex-wrap gap-3 @2xl:gap-4">
        <div className="min-w-0 grow basis-64 space-y-2 text-slate-700">
          <p>افتح إعدادات <bdi dir="ltr">MadarGraphics.exe</bdi> على جهاز الاستديو. تحقّق من عنوان مدار ثم انسخ البصمة العامة والصقها هنا.</p>
          <p className={hint}>بعد التسجيل، اختر صلاحيات الملقّن وكنترول <bdi>OGraf</bdi> لهذا الجهاز. تبقى متوقّفة حتى تؤكدها.</p>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="min-w-0 grow basis-44">
              <p className={hint}>عنوان مدار الحالي</p>
              <bdi dir="ltr" className="select-all font-mono text-sm text-slate-900">{window.location.origin}</bdi>
            </div>
            <button type="button" className={action} onClick={async()=>{
              try { await navigator.clipboard.writeText(window.location.origin); setNotice('نُسخ عنوان مدار.'); }
              catch { setNotice('حدّد العنوان المعروض وانسخه يدويًا.'); }
            }}><Copy size={16} aria-hidden />نسخ عنوان مدار</button>
          </div>
          <p className={hint}>استخدم HTTPS على الشبكة والإنترنت. يقتصر HTTP على عنوان محلي مثل <bdi dir="ltr">localhost</bdi> عند تشغيل مدار والمشغّل على الجهاز نفسه.</p>
        </div>
        <div className="min-w-0 grow-[2] basis-96 space-y-2">
          <div className="grid min-w-0 gap-2 @sm:grid-cols-2">
            <label className={label}>اسم الجهاز<input className={input} maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
            <label className={label}>نطاق الاتصال<select className={input} value={mode} onChange={e => setMode(e.target.value as GraphicsDevice['mode'])}>
              <option value="lan">الشبكة المحلية فقط</option><option value="internet">عبر الإنترنت</option>
            </select></label>
          </div>
          <p className={hint}>{mode === 'lan' ? 'يقبل عناوين الشبكة الخاصة والجهاز نفسه فقط.' :
            'يسمح باتصال الجهاز من الإنترنت أو الشبكة المحلية عبر HTTPS.'}</p>
          <label className={label}>البصمة العامة للجهاز<input className={input + ' font-mono text-sm aria-invalid:border-rose-600'} autoComplete="off" spellCheck={false}
            dir="ltr" aria-describedby={fingerprintHint} aria-invalid={!!fingerprint && !validPrint} placeholder="64 خانة" value={fingerprint}
            onChange={e => setFingerprint(e.target.value.trim().toLowerCase())} /></label>
          <div id={fingerprintHint} className="flex flex-wrap justify-between gap-2 text-xs leading-5" role="status">
            <span className={validPrint ? 'text-emerald-800' : fingerprint ? 'text-rose-800' : 'text-slate-600'}>
              {validPrint ? 'صيغة البصمة صحيحة' : 'أدخل ٦٤ خانة من 0–9 وa–f دون فواصل.'}
            </span>
            <bdi dir="ltr" className="font-mono tabular-nums text-slate-700">{fingerprint.length}/64</bdi>
          </div>
          {!deviceTransportAllowed(mode) && <p role="alert" className={warning}>افتح مدار عبر HTTPS للربط عبر الإنترنت.</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={!deviceTransportAllowed(mode) || !name.trim() || !validPrint}
              className={primary} onClick={() => void register()}>تسجيل الجهاز</button>
            <button type="button" className={action} onClick={() => setAdding(false)}>إغلاق</button>
          </div>
        </div>
      </div>
    </fieldset>}
    {!!items.length && <div className="flex min-w-0 flex-wrap items-center gap-2 @2xl:gap-5">
      <label className={label + ' grow basis-72'}>جهاز الكنترول<select className={input} disabled={busy} value={id}
        onChange={e => { setId(e.target.value); setNotice(''); setError(''); }}>
        <option value="">اختر الجهاز</option>
        {items.map(d => <option key={d.id} value={d.id}>{d.name} · {modeLabel[d.mode]} · {d.fingerprint.slice(-8)}</option>)}
      </select></label>
      {selected && <dl className="flex min-w-0 grow basis-80 flex-wrap gap-x-6 gap-y-2">
        <div className="min-w-0 grow basis-36">
          <dt className={hint}>آخر اتصال مسجّل</dt>
          <dd className="font-semibold tabular-nums"><bdi>{selected.lastSeenAt ? new Date(selected.lastSeenAt).toLocaleString('ar') : 'لم يتصل بعد'}</bdi></dd>
        </div>
        <div className="min-w-0 grow basis-36">
          <dt className={hint}>النشرة المعيّنة</dt>
          <dd className="font-semibold"><bdi>{selected.bulletinTitle || (selected.bulletinId ? 'نشرة مرتبطة' : 'لا توجد')}</bdi></dd>
        </div>
      </dl>}
    </div>}
    {selected && <>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-slate-700">
        <Badge variant={selected.connected ? 'success' : selected.connected === false ? 'default' : 'warning'}>
          {selected.connected ? 'متصل' : selected.connected === false ? 'بانتظار الاتصال' : 'حالة الاتصال غير مؤكّدة'}
        </Badge>
        {selected.connected && selected.state && <>
          {selected.state.fromCatalog && <span className="font-semibold">قائمة اختارها المشغّل من الجهاز</span>}
          <span className={selected.state.current ? '' : 'font-semibold text-amber-800'}>
            {selected.state.current ? 'النسخة الحالية' : 'نسخة سابقة لدى المشغّل'}
          </span>
          <span className="font-semibold">{selected.state.mode === 'output' ? 'تشغيل محلي' : 'معاينة'}</span>
          {!!selected.state.layers.length && <span>الطبقات · <bdi className="tabular-nums">{selected.state.layers.join('، ')}</bdi></span>}
          <span className={hint}>حالة المشغّل لا تؤكد البث.</span>
        </>}
        <details className="min-w-0 max-w-full @xs:ms-auto">
          <summary className="min-h-11 cursor-pointer rounded-lg py-2.5 text-sm font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600">مراجعة البصمة العامة</summary>
          <bdi dir="ltr" className="block select-all break-all rounded-lg bg-slate-50 px-3 py-2 text-start font-mono text-xs">{selected.fingerprint}</bdi>
        </details>
      </div>
      <StudioAccess key={JSON.stringify([selected.id, selected.revision])} device={selected}
        disabled={busy || !deviceTransportAllowed(selected.mode)}
        onSave={(prompter, ograf) => void changeStudio(selected, prompter, ograf)} />
      <div className="space-y-2 border-t border-slate-200 pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 grow basis-64">
            <p className="font-semibold">تصفّح النشرات والحلقات حسب التاريخ · {selected.allowCatalog ? 'مسموح' : 'متوقّف'}</p>
            <p className={hint}>{selected.allowCatalog ? 'يختار المشغّل قائمة ضمن صلاحياتك دون تغيير التعيين.' :
              'يتابع مشغّل الجرافيك النشرة المعيّنة فقط. صلاحيات الأداتين أعلاه مستقلة.'}</p>
          </div>
          <button type="button" className={action + ' grow @xl:grow-0'} disabled={busy || !deviceTransportAllowed(selected.mode)}
            onClick={() => void toggleCatalog(selected)}><CalendarDays size={16} aria-hidden />
            {selected.allowCatalog ? 'إيقاف التصفّح' : 'السماح بالتصفّح'}</button>
        </div>
        {stories && !bulletin && <p className="text-slate-600">اختر نشرة من قائمة المحطة لتعيينها للجهاز.</p>}
        {bulletin && (!approved.length || timing) && <p className={warning}>{timing || 'اعتمد قصة بجرافيك ظاهر قبل التعيين.'}</p>}
        {!deviceTransportAllowed(selected.mode) && <p className={warning}>افتح مدار عبر HTTPS لإدارة جهاز الإنترنت.</p>}
        <fieldset disabled={busy || !deviceTransportAllowed(selected.mode)} className="flex min-w-0 flex-wrap gap-2">
          {stories && <button type="button" className={primary + ' w-full @xl:w-auto'} disabled={!bulletin || !approved.length || !!timing || bulletin.id === selected.bulletinId}
            onClick={() => void change(selected, 'assign')}>{bulletin && bulletin.id === selected.bulletinId ? 'النشرة معيّنة لهذا الجهاز' : 'تعيين النشرة للجهاز'}</button>}
          {selected.bulletinId && <button type="button" className={action + ' grow @xl:grow-0'} onClick={() => void change(selected, 'detach')}>فك تعيين النشرة</button>}
          <button type="button" className="inline-flex min-h-11 grow items-center justify-center gap-2 rounded-lg px-3 py-2 font-semibold text-rose-700 hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-rose-600 disabled:opacity-50 @xl:ms-auto @xl:grow-0"
            onClick={() => void change(selected, 'revoke')}><Unlink size={16} aria-hidden />إلغاء ربط الجهاز</button>
        </fieldset>
      </div>
    </>}
    {busy && <p role="status" className="text-slate-600">جارٍ التحقّق…</p>}
    {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{error}</p>}
    {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-800">{notice}</p>}
  </section>;
}
