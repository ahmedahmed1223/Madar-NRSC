import { useEffect, useRef, useState } from 'react';
import { Link2, Monitor, RefreshCw } from 'lucide-react';
import type { Bulletin, BulletinStory } from '../../shared/bulletins';
import type { User } from '../../types';
import { apiService } from '../../services/api';
import { authClient } from '../../services/authClient';
import { ApiError } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { assignGraphicsDevice, canManageGraphicsDevices, deviceTransportAllowed, listGraphicsDevices,
  registerGraphicsDevice, revokeGraphicsDevice, type GraphicsDevice } from '../../services/graphicsControlDevices';
import { readOgrafPreview } from '../bulletins/OgrafReadinessPanel';
import { rundownTimingIssue, selectOgrafStories } from '../bulletins/ografRundownReadiness';

type Props = { user?: User; bulletin?: Bulletin; stories?: BulletinStory[] };
const button = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 font-bold disabled:opacity-50';
const secondary = button + ' border border-slate-300 hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-800';
const primary = button + ' bg-blue-700 text-white hover:bg-blue-800 dark:bg-blue-300 dark:text-slate-950';
const input = 'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 dark:border-slate-600 dark:bg-slate-900';
const modeLabel = { lan: 'الشبكة المحلية', internet: 'الإنترنت' };

export function GraphicsControlDevices(props: Props) {
  const user = props.user ?? (authClient.getSession() ? apiService.getCurrentUser() : undefined);
  if (!user || !canManageGraphicsDevices(user)) return null;
  return <Devices key={JSON.stringify([user.id, user.stationId, user.departmentId])} {...props} />;
}

function Devices({ bulletin, stories }: Props) {
  const [items, setItems] = useState<GraphicsDevice[]>([]);
  const [id, setId] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [fingerprint, setFingerprint] = useState('');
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
    className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 text-start text-sm text-slate-800 [overflow-wrap:anywhere] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="flex grow items-center gap-2 font-bold"><Monitor size={18} aria-hidden />أجهزة كنترول الجرافيك</h3>
      {secure && <button type="button" className={secondary} disabled={busy} onClick={() => void refresh()}>
        <RefreshCw size={15} aria-hidden />تحديث الأجهزة</button>}
      {secure && !adding && <button type="button" className={secondary} disabled={busy} onClick={() => setAdding(true)}>
        <Link2 size={15} aria-hidden />ربط جهاز جديد</button>}
    </div>
    {secure && <p className="text-xs leading-5">هذه أجهزة حسابك في المحطة والقسم الحاليين. يستمر الربط دون تجديد رمز التسليم.</p>}
    {!secure && <p>افتح مدار عبر HTTPS لإدارة الأجهزة. يقتصر HTTP على الجهاز نفسه في وضع الشبكة المحلية.</p>}
    {adding && <fieldset disabled={busy} className="min-w-0 space-y-2 rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
      <legend className="font-bold">ربط دائم دون رمز مؤقت</legend>
      <p>في إعدادات مشغّل ويندوز، أدخل عنوان مدار ثم انسخ البصمة العامة من المشغّل والصقها هنا.</p>
      <p className="text-xs leading-5">عنوان مدار الحالي <bdi dir="ltr" className="select-all font-mono">{window.location.origin}</bdi>.
        <button type="button" className={secondary + ' ms-2'} onClick={async()=>{
          try { await navigator.clipboard.writeText(window.location.origin); setNotice('نُسخ عنوان مدار.'); }
          catch { setNotice('حدّد العنوان المعروض وانسخه يدويًا.'); }
        }}>نسخ عنوان مدار</button>
        {' '}استخدم HTTPS على الشبكة والإنترنت. يقتصر HTTP على عنوان محلي مثل localhost عند تشغيل مدار والمشغّل على الجهاز نفسه.</p>
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        <label>اسم الجهاز<input className={input} maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
        <label>نطاق الاتصال<select className={input} value={mode} onChange={e => setMode(e.target.value as GraphicsDevice['mode'])}>
          <option value="lan">الشبكة المحلية فقط</option><option value="internet">عبر الإنترنت</option>
        </select></label>
      </div>
      <p className="text-xs">{mode === 'lan' ? 'يقبل عناوين الشبكة الخاصة والجهاز نفسه فقط.' :
        'يسمح باتصال الجهاز من الإنترنت أو الشبكة المحلية عبر HTTPS.'}</p>
      <label className="block">البصمة العامة للجهاز<input className={input + ' font-mono text-xs'} autoComplete="off" spellCheck={false}
        dir="ltr" aria-invalid={!!fingerprint && !validPrint} placeholder="64 خانة" value={fingerprint} onChange={e => setFingerprint(e.target.value.trim().toLowerCase())} /></label>
      <div className="flex flex-wrap justify-between gap-2 text-xs" role="status">
        <span>{validPrint ? 'صيغة البصمة صحيحة' : 'أدخل ٦٤ خانة من 0–9 وa–f دون فواصل.'}</span><bdi dir="ltr">{fingerprint.length}/64</bdi>
      </div>
      {!deviceTransportAllowed(mode) && <p role="alert">افتح مدار عبر HTTPS للربط عبر الإنترنت.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!deviceTransportAllowed(mode) || !name.trim() || !validPrint}
          className={primary} onClick={() => void register()}>تسجيل الجهاز</button>
        <button type="button" className={secondary} onClick={() => setAdding(false)}>إغلاق</button>
      </div>
    </fieldset>}
    {!!items.length && <label className="block">جهاز الكنترول<select className={input} disabled={busy} value={id}
      onChange={e => { setId(e.target.value); setNotice(''); setError(''); }}>
      <option value="">اختر الجهاز</option>
      {items.map(d => <option key={d.id} value={d.id}>{d.name} · {modeLabel[d.mode]} · {d.fingerprint.slice(-8)}</option>)}
    </select></label>}
    {selected && <>
      <p className="flex flex-wrap gap-2">
        <strong>{selected.connected ? 'متصل' : selected.connected === false ? 'بانتظار الاتصال' : 'حالة الاتصال غير مؤكّدة'}</strong>
        {selected.connected && selected.state && <>
          <span>{selected.state.current ? 'النسخة الحالية' : 'نسخة سابقة لدى المشغّل'}</span>
          <span>{selected.state.mode === 'output' ? 'تشغيل محلي' : 'معاينة'}</span>
          {!!selected.state.layers.length && <span>الطبقات · <bdi>{selected.state.layers.join('، ')}</bdi></span>}
          <span className="text-xs">حالة المشغّل لا تؤكد البث.</span>
        </>}
      </p>
      <p>آخر اتصال مسجّل · <bdi>{selected.lastSeenAt ? new Date(selected.lastSeenAt).toLocaleString('ar') : 'لم يتصل بعد'}</bdi>
        {' '}· النشرة المعيّنة · <strong><bdi>{selected.bulletinTitle || (selected.bulletinId ? 'نشرة مرتبطة' : 'لا توجد')}</bdi></strong></p>
      <details><summary className="cursor-pointer text-xs font-bold">مراجعة البصمة العامة</summary>
        <bdi dir="ltr" className="select-all font-mono text-xs">{selected.fingerprint}</bdi></details>
      {stories && !bulletin && <p>اختر نشرة من قائمة المحطة لتعيينها للجهاز.</p>}
      {bulletin && (!approved.length || timing) && <p>{timing || 'اعتمد قصة بجرافيك ظاهر قبل التعيين.'}</p>}
      {!deviceTransportAllowed(selected.mode) && <p>افتح مدار عبر HTTPS لإدارة جهاز الإنترنت.</p>}
      <fieldset disabled={busy || !deviceTransportAllowed(selected.mode)} className="flex min-w-0 flex-wrap gap-2">
        {stories && <button type="button" className={primary} disabled={!bulletin || !approved.length || !!timing || bulletin.id === selected.bulletinId}
          onClick={() => void change(selected, 'assign')}>{bulletin && bulletin.id === selected.bulletinId ? 'النشرة معيّنة لهذا الجهاز' : 'تعيين النشرة للجهاز'}</button>}
        {selected.bulletinId && <button type="button" className={secondary} onClick={() => void change(selected, 'detach')}>فك تعيين النشرة</button>}
        <button type="button" className={button + ' text-rose-700 dark:text-rose-300'} onClick={() => void change(selected, 'revoke')}>إلغاء ربط الجهاز</button>
      </fieldset>
    </>}
    {busy && <p role="status">جارٍ التحقّق…</p>}
    {error && <p role="alert" className="text-rose-700 dark:text-rose-300">{error}</p>}
    {notice && <p role="status" className="text-emerald-700 dark:text-emerald-300">{notice}</p>}
  </section>;
}
