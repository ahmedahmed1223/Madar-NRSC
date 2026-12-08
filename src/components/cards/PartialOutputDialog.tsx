import { useEffect, useId, useRef, useState } from 'react';
import { newId } from '../../shared/ids';
import { MAX_PARTIAL_REMAINING, MAX_PARTIAL_SECONDS, type CardLink, type CardLogEntry } from '../../shared/productionCards';

interface Material {
  id: string;
  title: string;
  mediaType: string;
  durationSeconds?: number;
}

interface Props {
  stepId: string;
  reviseOutputId?: string;
  materials: Material[];
  links: CardLink[];
  busy: boolean;
  onClose: () => void;
  onSave: (entry: CardLogEntry) => Promise<boolean>;
}

const field = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 focus-visible:ring-2 focus-visible:ring-blue-600';
const linkKey = (link: CardLink) => JSON.stringify([link.url, link.label]);
const pick = 'flex min-h-11 min-w-0 cursor-pointer items-center gap-2 break-all text-sm text-slate-800';

export function PartialOutputDialog({ stepId, reviseOutputId, materials, links, busy, onClose, onSave }: Props) {
  const prefix = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [entryId] = useState(() => newId('log'));
  const [text, setText] = useState('');
  const [remaining, setRemaining] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [selectedLinks, setSelectedLinks] = useState<string[]>([]);
  const [mediaId, setMediaId] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [error, setError] = useState('');
  const pickedMaterials = materials.filter(item => selected.includes(item.id));
  const pickedLinks = links.filter(link => selectedLinks.includes(linkKey(link)));
  const timed = pickedMaterials.filter(item => item.mediaType === 'VIDEO' || item.mediaType === 'AUDIO');
  const source = timed.find(item => item.id === mediaId);
  const duration = source?.durationSeconds && Number.isFinite(source.durationSeconds) && source.durationSeconds > 0 ? source.durationSeconds : undefined;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const submit = async () => {
    if (busy || !text.trim()) return;
    setError('');
    if (pickedMaterials.length !== selected.length || pickedLinks.length !== selectedLinks.length || (mediaId && !source)) {
      setSelected(pickedMaterials.map(item => item.id));
      setSelectedLinks(pickedLinks.map(linkKey));
      if (mediaId && !source) { setMediaId(''); setStart(''); setEnd(''); }
      setError('بعض المرفقات لم تعد متاحة. استُبعدت من الاختيار؛ راجع الباقي قبل الحفظ.');
      return;
    }
    const startSeconds = Number(start);
    const endSeconds = Number(end);
    if (source && (!start.trim() || !end.trim() || !Number.isInteger(startSeconds) ||
      !Number.isInteger(endSeconds) || startSeconds < 0 || endSeconds <= startSeconds || endSeconds > MAX_PARTIAL_SECONDS)) {
      setError('أدخل بداية ونهاية بالثواني الصحيحة؛ النهاية بعد البداية.');
      return;
    }
    if (source && duration !== undefined && endSeconds > duration) {
      setError('نهاية النطاق تتجاوز مدة المادة.');
      return;
    }
    const saved = await onSave({
      id: entryId, kind: 'NOTE', stepId, text: text.trim(), delivery: 'PARTIAL',
      mediaIds: pickedMaterials.map(item => item.id),
      deliveryLinks: pickedLinks,
      partial: {
        ...(reviseOutputId ? { reviseOutputId } : {}),
        ...(remaining.trim() ? { remaining: remaining.trim() } : {}),
        ...(source ? { range: { mediaId: source.id, startSeconds, endSeconds } } : {}),
      },
    });
    if (!saved) setError('لم يُحفظ التسليم. النص باقٍ هنا؛ راجع المرفقات أو صلاحية المهمة ثم أعد المحاولة.');
  };

  return <dialog ref={dialog} aria-labelledby={prefix + '-title'} dir="rtl"
    className="m-auto max-h-[88dvh] w-[min(calc(100%-2rem),36rem)] max-w-[calc(100%-2rem)] overflow-y-auto rounded-xl bg-white p-4 text-slate-900 shadow-xl backdrop:bg-slate-950/60 sm:p-6"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form className="grid gap-4" noValidate onSubmit={event => { event.preventDefault(); void submit(); }}>
      <header>
        <h2 id={prefix + '-title'} className="text-lg font-bold">{reviseOutputId ? 'إرسال إصدار جديد' : 'تسليم إفادة أولية'}</h2>
        <p className="mt-1 text-sm leading-6 text-slate-700">{reviseOutputId ? 'سيرتبط هذا الإصدار بالتسليم المعاد ويبقى الإصدار السابق في السجل. لا تتغيّر حالة المهمة.' : 'وثّق ما أصبح متاحًا. تبقى المهمة بحالتها، ولا يُحسب هذا إنجازًا نهائيًا.'}</p>
      </header>
      <fieldset className="grid min-w-0 gap-4" disabled={busy}>
        <label className="grid gap-1 font-semibold">الإفادة والمخرجات المتاحة
          <textarea className={field + ' font-normal'} autoFocus rows={3} required maxLength={3000} value={text} onChange={event => setText(event.target.value)} />
        </label>
        <label className="grid gap-1 font-semibold">المتبقي من العمل
          <textarea className={field + ' font-normal'} placeholder="اختياري" rows={2} maxLength={MAX_PARTIAL_REMAINING} value={remaining} onChange={event => setRemaining(event.target.value)} />
        </label>
        {(materials.length > 0 || links.length > 0) && <details className="min-w-0 rounded-lg border border-slate-200 px-3" open>
          <summary className="min-h-11 cursor-pointer py-2 font-semibold">مرفقات هذا التسليم ({pickedMaterials.length + pickedLinks.length})</summary>
          <div className="max-h-40 overflow-y-auto">
            {materials.map(item => <label key={item.id} className={pick}>
              <input type="checkbox" className="size-4 shrink-0" checked={selected.includes(item.id)} onChange={event => {
                const checked = event.target.checked;
                setSelected(items => checked ? [...items, item.id] : items.filter(id => id !== item.id));
                if (!checked && mediaId === item.id) { setMediaId(''); setStart(''); setEnd(''); }
              }} />
              {item.title}
            </label>)}
            {links.map(link => <label key={linkKey(link)} className={pick}>
              <input type="checkbox" className="size-4 shrink-0" checked={selectedLinks.includes(linkKey(link))} onChange={event => {
                const checked = event.target.checked;
                setSelectedLinks(items => checked ? [...items, linkKey(link)] : items.filter(key => key !== linkKey(link)));
              }} />
              {link.label || link.url}
            </label>)}
          </div>
        </details>}
        {timed.length > 0 && <div className="grid min-w-0 gap-2">
          <label className="grid min-w-0 gap-1 font-semibold">مادة النطاق الزمني
            <select className={field + ' truncate font-normal'} value={mediaId} onChange={event => { setMediaId(event.target.value); setStart(''); setEnd(''); setError(''); }}>
              <option value="">بلا نطاق زمني</option>
              {timed.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </label>
          {source && <>
            <div className="grid grid-cols-2 gap-2">
              <label className="grid min-w-0 gap-1 text-sm font-semibold">البداية (ثانية)
                <input type="number" inputMode="numeric" dir="ltr" min={0} max={duration ?? MAX_PARTIAL_SECONDS} className={field} required value={start} onChange={event => { setStart(event.target.value); setError(''); }} />
              </label>
              <label className="grid min-w-0 gap-1 text-sm font-semibold">النهاية (ثانية)
                <input type="number" inputMode="numeric" dir="ltr" min={1} max={duration ?? MAX_PARTIAL_SECONDS} className={field} required value={end} onChange={event => { setEnd(event.target.value); setError(''); }} />
              </label>
            </div>
            <p className="text-sm text-slate-700">{duration === undefined ? 'مدة المصدر غير معروفة؛ الأوقات التي تدخلها للرجوع إليها فقط.' : `مدة المصدر: ${duration} ثانية. النطاق مرجع، لا يقص الملف.`}</p>
          </>}
        </div>}
      </fieldset>
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-2 text-sm text-rose-800">{error}</p>}
      <footer className="flex flex-wrap gap-2 border-t border-slate-200 pt-3">
        <button type="submit" disabled={busy || !text.trim()} className="min-h-11 rounded-lg bg-blue-700 px-3 font-bold text-white focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-60">{busy ? 'جارٍ التسجيل…' : 'تسجيل التسليم الجزئي'}</button>
        <button type="button" disabled={busy} onClick={onClose} className="min-h-11 rounded-lg border border-slate-300 px-3 font-semibold focus-visible:ring-2 focus-visible:ring-blue-600">إلغاء</button>
      </footer>
    </form>
  </dialog>;
}
