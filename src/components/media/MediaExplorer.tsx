import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronLeft, ChevronRight, Ellipsis, Eye, Link2, Star, X } from 'lucide-react';
import type { MediaAsset } from '../../types';
import { notify } from '../../services/notify';
import { sharedTerminalEnabled } from '../../services/sharedTerminal';
import { MediaThumbnail } from './MediaThumbnail';
import './MediaExplorer.css';

// Explicit details and quick look are separate players. Never start playback
// automatically or carry a position across files, a failed load or a live stream.
export function copyPreviewPosition(from: HTMLMediaElement | null, to: HTMLMediaElement | null) {
  if (!from || !to || !from.src || from.src !== to.src || !from.readyState || !to.readyState || from.error || to.error ||
      !Number.isFinite(from.duration) || !Number.isFinite(to.duration)) return;
  const time = from.currentTime;
  if (time >= 0 && time <= to.duration && time !== to.currentTime) {
    const seek = () => {
      try { to.currentTime = time; } catch { /* The resource may no longer be seekable. */ }
    };
    // Native WebKit can report the target through loadeddata then settle on frame zero.
    // Recheck the first completed seek only, cancelling on any user input or new source.
    if (to.currentTime === 0 && time > 0.05) {
      const src = to.src;
      const watch = new AbortController();
      const stop = () => watch.abort();
      const options = {once:true,signal:watch.signal};
      for (const event of ['pointerdown','keydown','play','emptied','error']) to.addEventListener(event,stop,options);
      to.addEventListener('seeked', () => {
        stop();
        if (to.isConnected && to.src === src && to.paused && !to.seeking && to.currentTime < 0.05) seek();
      }, options);
    }
    seek();
  }
}

export const explorerAction = 'inline-flex shrink-0 size-11 lg:pointer-fine:size-9 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 hover:text-blue-800 focus-visible:ring-2 focus-visible:ring-blue-600 aria-pressed:bg-blue-50 aria-pressed:text-blue-800 disabled:opacity-40';
export const assetBytes = (a: MediaAsset) => a.fileSizeBytes ?? a.fileSize;
export function byteLabel(value?: number) {
  if (value == null) return '—';
  const unit = Math.max(0, Math.min(4, Math.floor(Math.log(Math.max(1, value)) / Math.log(1024))));
  return Number((value / 1024 ** unit).toFixed(1)) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][unit];
}

/** Preferences only. Never persist the URL or contents of a file. */
export function useExplorerPreference<T>(key: string, initial: T, valid: (value: unknown) => value is T) {
  const read = () => {
    try {
      if (sharedTerminalEnabled()) return initial;
      const value: unknown = JSON.parse(localStorage.getItem(key) || 'null');
      return valid(value) ? value : initial;
    } catch { return initial; }
  };
  const [state, setState] = useState(() => ({ key, value: read() }));
  const value = state.key === key ? state.value : read();
  const save = (next: T) => {
    setState({ key, value: next });
    try {
      if (!sharedTerminalEnabled()) localStorage.setItem(key, JSON.stringify(next));
    } catch { notify({ type: 'warning', message: 'تعذّر حفظ التفضيلات على الجهاز.' }); }
  };
  return [value, save] as const;
}

export function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

/** Resolve via Madar, never send a temporary provider URL to another employee. */
export function assetLink(id: string) {
  return window.location.origin + '/media/' + encodeURIComponent(id);
}

export function CopyMediaLink({ links, label, withText = false, className = explorerAction }: {
  links: string[]; label: string; withText?: boolean; className?: string;
}) {
  const [copied, setCopied] = useState('');
  const text = links.join('\n');
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(''), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const done = !!text && copied === text;
  const message = links.length > 1 ? 'تم نسخ الروابط' : 'تم نسخ الرابط';
  return <button type="button" aria-label={label} title={done ? message : label} disabled={!text} className={className}
    onClick={async () => {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(text);
      } catch {
        setCopied('');
        notify({ type: 'error', message: 'تعذّر النسخ. اسمح للمتصفح بالوصول إلى الحافظة ثم أعد المحاولة.' });
      }
    }}>
    {done ? <Check size={17} className="text-emerald-700" aria-hidden /> : <Link2 size={17} aria-hidden />}
    <span role="status" className={withText ? '' : 'sr-only'}>{done ? message : withText ? label : ''}</span>
  </button>;
}

export function AssetMenu({ anchor, onClose, children }: {
  anchor: { x: number; y: number; trigger: HTMLElement }; onClose: () => void; children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = box.current!;
    node.style.top = Math.max(6, Math.min(anchor.y, window.innerHeight - node.offsetHeight - 8)) + 'px';
    node.style.left = Math.max(6, Math.min(anchor.x - node.offsetWidth, window.innerWidth - node.offsetWidth - 8)) + 'px';
    node.querySelector('button')?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (!node.contains(event.target as Node) && !anchor.trigger.contains(event.target as Node)) onClose();
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', onClose);
    document.addEventListener('scroll', outside, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', onClose);
      document.removeEventListener('scroll', outside, true);
    };
  }, [anchor, onClose]);
  return createPortal(<div role="group" aria-label="خيارات المادة" ref={box} dir="rtl"
    className="fixed z-50 grid max-h-[80dvh] w-56 max-w-[94vw] overflow-auto rounded-xl border border-slate-200 bg-white p-1 text-sm text-slate-900 shadow-lg [&>button]:flex [&>button]:min-h-11 [&>button]:items-center [&>button]:gap-2 [&>button]:rounded-lg [&>button]:px-3 [&>button:hover]:bg-slate-100"
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) onClose(); }}
    onKeyDown={e => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); anchor.trigger.focus(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const items = Array.from(e.currentTarget.querySelectorAll('button'));
        items[(items.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      }
    }}>{children}</div>, document.body);
}

export function AssetOptions({ name, favorite, toggle, open, expanded }: {
  name: string; favorite: boolean; toggle: () => void; open: (el: HTMLButtonElement) => void; expanded: boolean;
}) {
  const action = favorite ? 'إزالة من المفضلة' : 'إضافة إلى المفضلة';
  return <>
    <button type="button" className={explorerAction} title={action} aria-label={action + ' · ' + name} aria-pressed={favorite} onClick={toggle}>
      <Star size={16} fill={favorite ? 'currentColor' : 'none'} aria-hidden />
    </button>
    <button type="button" className={explorerAction} title="المزيد" data-asset-options aria-expanded={expanded}
      aria-label={'خيارات ' + name} onClick={e => open(e.currentTarget)}><Ellipsis size={18} aria-hidden /></button>
  </>;
}

export function MediaInspector({ asset, index, total, step, close, open, children }: {
  asset: MediaAsset; index: number; total: number; step: (delta: number) => void; close: () => void; open: () => void; children: ReactNode;
}) {
  const title = asset.title || asset.fileName;
  const url = asset.fileUrl || asset.url;
  const [failed, setFailed] = useState('');
  const surface = 'w-full max-h-[42dvh] object-contain';
  return <aside data-media-inspector aria-label="المعاينة السريعة" className="midone-panel min-w-0 space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-sm @4xl:sticky @4xl:top-2 @4xl:max-h-[85dvh] @4xl:overflow-auto">
    <div className="flex items-center justify-between gap-1">
      <button type="button" className={explorerAction} aria-label="المادة السابقة" disabled={!index} onClick={() => step(-1)}><ChevronRight size={18}/></button>
      <span className="tabular-nums text-slate-600" aria-live="polite">{index + 1} من {total}</span>
      <button type="button" className={explorerAction} aria-label="المادة التالية" disabled={index >= total - 1} onClick={() => step(1)}><ChevronLeft size={18}/></button>
      <button type="button" className={explorerAction} aria-label="إغلاق المعاينة السريعة" onClick={close}><X size={17}/></button>
    </div>
    <div key={asset.id} className="theme-fixed relative grid min-h-32 place-items-center overflow-hidden rounded-lg bg-slate-950 text-white">
      {url && failed === url ? <p role="status" className="p-3">تعذّرت المعاينة. افتح التفاصيل للتحقق من الملف.</p>
        : url && asset.mediaType === 'VIDEO' ? <video src={url} controls preload="metadata" aria-label={title} className={surface} onError={() => setFailed(url)} />
        : url && asset.mediaType === 'AUDIO' ? <audio src={url} controls preload="metadata" aria-label={title} className="w-full min-w-0" onError={() => setFailed(url)} />
        : url && asset.mediaType === 'IMAGE' ? <img src={url} alt={title} className={surface} onError={() => setFailed(url)} />
        : <MediaThumbnail asset={asset} className={surface} icon={<span className="text-xs">المعاينة غير متاحة</span>} />}
    </div>
    <h3 className="break-words font-bold [overflow-wrap:anywhere]" dir="auto">{title}</h3>
    <p className="flex flex-wrap justify-between gap-1 text-xs text-slate-600"><span>{asset.uploadedByName || asset.ownerName}</span><bdi>{byteLabel(assetBytes(asset))}</bdi></p>
    {children}
    <button type="button" onClick={open} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-2 font-bold text-white hover:bg-blue-800"><Eye size={16}/>فتح التفاصيل والتحرير</button>
  </aside>;
}
