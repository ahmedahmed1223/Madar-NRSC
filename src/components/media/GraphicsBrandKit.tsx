import { useEffect, useRef, useState } from 'react';
import { Palette, RefreshCw, X } from 'lucide-react';
import { apiFetch, ApiError } from '../../services/http';
import type { GraphicsLibraryItem } from '../../services/graphicsStudioDraftsApi';
import { parseOgrafTemplateDocument, type OgrafTemplateDocument } from '../../shared/ografTemplateDocument';
import { confirmDialog } from '../../services/dialogs';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';

type Kit = {
  revision: number; background: string; foreground: string; accent: string;
  references: { candidateId: string; revision: number; name: string }[]; canManage: boolean;
};
const url = '/api/v1/graphics-studio/drafts/brand-kit';
const slots = [['background', 'الخلفية'], ['foreground', 'النص'], ['accent', 'التمييز']] as const;

export function GraphicsBrandKit({ items, action, onDuplicate, busy }: {
  items: GraphicsLibraryItem[]; action: string; busy: boolean; onDuplicate?: (doc: OgrafTemplateDocument) => void;
}) {
  const [saved, setSaved] = useState<Kit>();
  const [kit, setKit] = useState<Kit>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const request = useRef<AbortController | null>(null);
  const changed = !!kit && JSON.stringify(saved) !== JSON.stringify(kit);
  const disabled = busy || pending;
  useEffect(() => () => request.current?.abort(), []);
  useUnsavedChangesGuard(changed);
  async function run(operation: 'refresh' | 'save' | 'copy', id?: string) {
    if (request.current || disabled) return;
    if (operation === 'save' && (!changed || !kit?.canManage)) return;
    if (operation !== 'copy' && changed && !await confirmDialog({
      title: operation === 'save' ? 'حفظ هوية القسم' : 'إعادة تحميل الهوية',
      message: operation === 'save' ? 'تظهر التعديلات لمصممي القسم عند تحديث الهوية. تبقى النسخ السابقة كما هي.'
        : 'ستفقد تعديلات الهوية التي لم تحفظها.', confirmLabel: operation === 'save' ? 'حفظ' : 'إعادة تحميل',
    })) return;
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setPending(true); setMessage('');
    try {
      if (operation === 'copy' && kit && id) {
        const data = await apiFetch<unknown>(url + '/' + encodeURIComponent(id) + '?version=' + kit.revision, { signal, cache: 'no-store' });
        if (signal.aborted) return;
        const doc = parseOgrafTemplateDocument(data);
        let band: string | undefined;
        const layers = doc.layers.map(layer => {
          if (layer.locked) return layer;
          if (layer.kind === 'text') return { ...layer, color: kit.foreground };
          if (layer.kind !== 'shape') return layer;
          band ??= layer.color;
          return { ...layer, color: layer.color === band ? kit.background : kit.accent };
        });
        onDuplicate?.({ ...doc, layers });
        return;
      }
      const result = await apiFetch<Kit>(url, { signal, cache: 'no-store', ...(operation === 'save' && kit && {
        method: 'PUT', json: { revision: kit.revision, foreground: kit.foreground, background: kit.background,
          accent: kit.accent, references: kit.references.map(({ candidateId, revision }) => ({ candidateId, revision })) },
      }) });
      if (signal.aborted) return;
      setKit(result); setSaved(result);
      if (operation === 'save') setMessage('حُفظت هوية القسم.');
    } catch (error) {
      if (!signal.aborted) setMessage(error instanceof ApiError && error.status === 409
        ? 'تغيّرت الهوية أو لم يعد أحد القوالب متاحًا. حدّث الهوية وتأكد من أن القوالب صُممت في مدار.'
        : 'تعذّر الوصول إلى هوية القسم. تحقق من صلاحياتك والاتصال.');
    } finally {
      if (!signal.aborted) { setPending(false); request.current = null; }
    }
  }
  return <details className="rounded-lg border border-slate-200 p-2 text-sm dark:border-slate-700"
    onToggle={event => { if (event.currentTarget.open && !kit) void run('refresh'); }}>
    <summary className="cursor-pointer py-1 font-bold"><Palette className="mx-1 inline" size={17} aria-hidden />
      هوية القسم وقوالب البداية {kit && '· ' + kit.references.length}{changed && ' · تعديلات غير محفوظة'}</summary>
    <div className="flex flex-wrap items-center gap-2 py-2">
      <button type="button" className={action} disabled={disabled} onClick={() => void run('refresh')}>
        <RefreshCw size={15} aria-hidden className="me-1" />تحديث الهوية</button>
      {kit && slots.map(([key, label]) => <label key={key} className="inline-flex items-center gap-1">{label}
        <input type="color" disabled={!kit.canManage || disabled} value={kit[key]} className="size-10"
          onChange={event => setKit({ ...kit, [key]: event.target.value })} /></label>)}
      {kit && <span className="rounded-md border-s-8 px-4 py-2 font-bold" style={{ color: kit.foreground, backgroundColor: kit.background,
        borderColor: kit.accent }}>نشرة الأخبار</span>}
    </div>
    {kit && <fieldset disabled={disabled} className="min-w-0 space-y-2">
      {kit.canManage && <div className="flex flex-wrap gap-2">
        <select aria-label="إضافة قالب لهوية القسم" className={action + ' max-w-full'} value="" disabled={kit.references.length >= 24}
          onChange={event => {
            const item = items.find(row => row.id === event.target.value);
            if (item) setKit({ ...kit, references: [...kit.references, { candidateId: item.id, revision: item.revision, name: item.name }] });
          }}>
          <option value="">إضافة قالب مدار معتمد من النتائج</option>
          {items.filter(item => item.folder !== 'archive' && !kit.references.some(r => r.candidateId === item.id)).map(item =>
            <option value={item.id} key={item.id}>{item.name} · {item.revision}</option>)}
        </select>
        <button type="button" className={action} disabled={!changed || kit.foreground === kit.background}
          onClick={() => void run('save')}>حفظ هوية القسم</button>
        {changed && <button type="button" className={action} onClick={() => { setKit(saved); setMessage(''); }}>إلغاء التغييرات</button>}
        {kit.foreground === kit.background && <p role="alert">اختر لونًا للنص يختلف عن الخلفية.</p>}
      </div>}
      {!kit.references.length && <p>لم يُحدّد القسم قوالب بداية بعد.</p>}
      {kit.references.map(ref => <div key={ref.candidateId} className="flex flex-wrap items-center gap-2">
        <bdi className="min-w-0 break-words">{ref.name} · {ref.revision}</bdi>
        {onDuplicate && <button type="button" className={action} disabled={changed}
          onClick={() => void run('copy', ref.candidateId)}>مسودة بألوان القسم</button>}
        {kit.canManage && <button type="button" className={action} aria-label={'إزالة من هوية القسم · ' + ref.name}
          onClick={() => setKit({ ...kit, references: kit.references.filter(r => r !== ref) })}><X size={16} aria-hidden /></button>}
      </div>)}
      {!!kit.references.length && <p>تُطبّق الألوان على النصوص والأشكال غير المقفلة في النسخة الجديدة فقط. راجعها قبل الحفظ.</p>}
    </fieldset>}
    <p role="status">{pending ? 'جارٍ التحديث…' : message}</p>
  </details>;
}
