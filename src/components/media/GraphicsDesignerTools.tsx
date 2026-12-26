import { useState } from 'react';
import { z } from 'zod';
import type { Motion, StudioClipboard } from './graphicsStudioTools';

const effect = z.enum(['fade', 'reveal', 'slideUp', 'slideRight']);
const length = z.int().min(80).max(3000);
const transform = { rotation: z.int().min(-720).max(720).optional(), scale: z.int().min(1).max(400).optional() };
const motion = z.strictObject({
  ...transform, textMode: z.enum(['words', 'ticker']).optional(), textMs: z.int().min(160).max(120000).optional(),
  entrance: effect.optional(), entranceMs: length.optional(), exit: effect.optional(), exitMs: length.optional(),
  easing: z.enum(['linear', 'easeOut', 'smooth']).optional(),
  frames: z.array(z.strictObject({ at: z.int().min(1).max(100), x: z.int(), y: z.int(),
    opacity: z.int().min(0).max(100), ...transform })).max(12).optional(),
});
const axis = z.number().min(0).max(100).optional();
const preferences = z.object({
  sizes: z.tuple([z.int().min(14).max(27), z.int().min(18).max(32)]),
  rulers: z.boolean(), smart: z.boolean(), step: z.int().min(5).max(200),
  x: axis, y: axis, fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)]),
  library: z.array(z.object({ name: z.string().trim().min(1).max(50), motion })).max(24),
});
type Preferences = z.infer<typeof preferences>;
export type Guides = Pick<Preferences, 'rulers' | 'smart' | 'x' | 'y' | 'step'>;
const defaults: Preferences = { sizes: [17, 21], step: 20, rulers: false, smart: false, fps: 25, library: [] };

// This hook lives above the document key. The clipboard only survives switches inside this studio.
export function useDesignerTools(key?: string) {
  const [clipboard, setClipboard] = useState<StudioClipboard>({});
  const [local, setLocal] = useState(!!key);
  const [settings, set] = useState<Preferences>(() => {
    try { return key ? preferences.parse(JSON.parse(localStorage.getItem(key) || 'null')) : defaults; }
    catch { return defaults; }
  });
  const change = (patch: Partial<Preferences>) => {
    const next = preferences.safeParse({ ...settings, ...patch });
    if (!next.success) return false;
    set(next.data);
    if (key) {
      try { localStorage.setItem(key, JSON.stringify(next.data)); }
      catch { setLocal(false); }
    }
    return true;
  };
  return { clipboard, setClipboard, local, settings, change };
}
export type DesignerTools = ReturnType<typeof useDesignerTools>;
export type StudioCommand = 'copy' | 'paste' | 'copyMotion' | 'pasteMotion';

export function GraphicsDesignerTools({ tools, command, active, motion: current, message }: {
  tools: DesignerTools; command: (value: StudioCommand, saved?: Motion) => void;
  active: boolean; motion?: Motion; message: string;
}) {
  const { settings, change, clipboard, local } = tools;
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const { library } = settings;
  const store = () => {
    if (!current || !name.trim()) return;
    if (library.some(item => item.name === name.trim())) return setError('هذا الاسم موجود. اختر اسمًا آخر.');
    if (!change({ library: [...library, { name: name.trim(), motion: current }] })) return setError('راجع الحركة أو احذف نمطًا عند بلوغ 24 حركة.');
    setError(''); setName('');
  };
  return <div className="studio-inserts">
    <details>
      <summary>نسخ ولصق بين التصاميم</summary>
      <div className="grid grid-cols-2 gap-1">
        <button type="button" disabled={!active} title="Ctrl+C" onClick={() => command('copy')}>نسخ الطبقات</button>
        <button type="button" disabled={!clipboard.layers} title="Ctrl+V" onClick={() => command('paste')}>لصق الطبقات</button>
        <button type="button" disabled={!current} title="Ctrl+Shift+C" onClick={() => command('copyMotion')}>نسخ الحركة</button>
        <button type="button" disabled={!active || !clipboard.motion} title="Ctrl+Shift+V" onClick={() => command('pasteMotion')}>لصق الحركة</button>
      </div>
      <p>انسخ من الطبقة النشطة ثم الصق في التحديد. تُفرغ الحافظة عند مغادرة الاستوديو.</p>
    </details>
    <details>
      <summary>مكتبة حركاتي ({library.length})</summary>
      <p>{local ? 'تُحفظ لهذا الحساب في هذا المتصفّح.' : 'متاحة حتى مغادرة الاستوديو.'}</p>
      <label>اسم الحركة<input maxLength={50} value={name} onChange={e => { setName(e.target.value); setError(''); }}/></label>
      <button type="button" disabled={!current || !name.trim()} onClick={store}>حفظ حركة الطبقة</button>
      {error && <p role="alert">{error}</p>}
      {library.map(item => <div className="flex min-w-0 gap-1" key={item.name}>
        <button type="button" className="min-w-0 grow truncate" disabled={!active}
          onClick={() => command('pasteMotion', item.motion as Motion)}>تطبيق {item.name}</button>
        <button type="button" aria-label={'حذف حركة ' + item.name}
          onClick={() => change({ library: library.filter(entry => entry !== item) })}>حذف</button>
      </div>)}
    </details>
    {message && <p role="status" className="px-2">{message}</p>}
    <details>
      <summary>المساطر وأدلّة المحاذاة</summary>
      <div className="grid gap-1">
        <button type="button" aria-pressed={settings.rulers} onClick={() => change({ rulers: !settings.rulers })}>المساطر</button>
        <button type="button" aria-pressed={settings.smart} onClick={() => change({ smart: !settings.smart })}>الالتقاط الذكي</button>
        <label>خطوة الشبكة بالبكسل<select value={settings.step} onChange={e => change({ step: Number(e.target.value) })}>
          {[5, 10, 20, 40, 50, 100].map(value => <option key={value}>{value}</option>)}
        </select></label>
        {(['x', 'y'] as const).map(axis => <label key={axis}>{axis === 'x' ? 'دليل رأسي ٪' : 'دليل أفقي ٪'}
          <input type="number" min={0} max={100} value={settings[axis] ?? ''} placeholder="دون دليل"
            onChange={e => change({ [axis]: e.target.value === '' ? undefined : e.target.valueAsNumber })}/>
        </label>)}
        <p>أثناء السحب، اضغط Alt لتجاوز الالتقاط.</p>
        <button type="button" onClick={() => change({ ...defaults, library })}>إعادة ضبط مساحة العمل</button>
      </div>
    </details>
  </div>;
}
