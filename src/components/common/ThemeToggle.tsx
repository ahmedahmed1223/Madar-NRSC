import React, { useEffect, useRef, useState } from 'react';
import { Check, Monitor, Moon, Sun, Waves } from 'lucide-react';
import { useTheme } from '../../hooks/useTheme';
import { useUiStyle } from '../../hooks/useUiStyle';
import { UI_STYLES, UI_STYLE_OPTIONS } from '../../shared/uiStyle';
import { MOTION_LEVELS, subscribeMotion, motionLevel, setMotionLevel, type MotionLevel, setReducedMotion, setTextScale, TEXT_SCALES, textScale, type ThemePreference } from '../../services/theme';

const OPTIONS: { id: ThemePreference; label: string; hint: string; icon: typeof Sun }[] = [
  { id: 'light', label: 'نهاري', hint: 'خلفية فاتحة', icon: Sun },
  { id: 'dark', label: 'ليلي', hint: 'مريح في الاستوديو والمناوبات الليلية', icon: Moon },
  { id: 'system', label: 'حسب الجهاز', hint: 'يتبع إعداد النظام تلقائياً', icon: Monitor },
];

/** Move focus without scrolling the active editor. If a compact menu needs
 * to scroll, keep that movement inside the menu/account popover only. */
function focusMenuItem(item: HTMLButtonElement | undefined | null, menu: HTMLDivElement | null) {
  if (!item) return;
  item.focus({ preventScroll: true });
  for (const viewport of [menu, menu?.closest<HTMLElement>('.workspace-popover')]) {
    if (!viewport || viewport.scrollHeight <= viewport.clientHeight) continue;
    const target = item.getBoundingClientRect();
    const bounds = viewport.getBoundingClientRect();
    if (target.top < bounds.top) viewport.scrollTop += target.top - bounds.top;
    else if (target.bottom > bounds.bottom) viewport.scrollTop += target.bottom - bounds.bottom;
  }
}

/** Day, night, or follow the device (remembered on this device). */
export const ThemeToggle: React.FC<{ className?: string; onDark?: boolean }> = ({ className = '', onDark = false }) => {
  const { mode, preference, broadcast, setPreference } = useTheme();
  const { preference: uiStylePref, organizationStyle, setPreference: setUiStylePref } = useUiStyle();
  const [open, setOpen] = useState(false);
  const level = React.useSyncExternalStore(subscribeMotion, motionLevel);
  const calm = level === 'reduced' || level === 'off';
  const [scale, setScale] = useState(textScale);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    focusMenuItem(menu.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]'), menu.current);
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const label = `المظهر: ${OPTIONS.find((o) => o.id === preference)?.label}${broadcast ? ' · غرفة البث داكنة مؤقتًا' : ''}`;
  return (
    <div ref={ref} className={`relative ${className}`} onBlur={event => {
      // WebKit can blur a focused option before clicking another menu button.
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        className={'inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-xl transition-colors ' + (onDark
          ? 'theme-fixed border border-slate-600 bg-slate-900 text-slate-100 hover:bg-slate-700 focus-visible:outline-white'
          : 'text-slate-600 hover:text-slate-800 hover:bg-slate-100')}
      >
        {mode === 'dark' ? <Moon className="w-5 h-5" /> : <Sun className="w-5 h-5" />}
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label="المظهر" className="theme-options max-h-[min(39rem,72dvh)] overflow-y-auto overscroll-contain absolute top-full mt-2 end-0 z-50 w-60 bg-white border border-slate-200 rounded-2xl shadow-xl p-1.5 text-start" onKeyDown={event => {
          // Forward Tab follows the document order. Reverse Tab returns to this menu's trigger.
          if (event.key === 'Escape' || (event.key === 'Tab' && event.shiftKey)) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            button.current?.focus({ preventScroll: true });
            return;
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          const step = event.key === 'ArrowUp' ? -1 : 1;
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + step + items.length) % items.length;
          event.preventDefault();
          focusMenuItem(items[next], menu.current);
        }}>
          {broadcast && <p role="note" className="px-2 py-1 text-xs text-slate-600">تبقى غرفة البث داكنة؛ يظهر تفضيلك عند العودة إلى النظام.</p>}
          {OPTIONS.map((o) => {
            const Icon = o.icon;
            const active = preference === o.id;
            return (
              <button
                key={o.id}
                type="button"
                role="menuitemradio"
                tabIndex={-1}
                aria-checked={active}
                onClick={() => {
                  setPreference(o.id);
                  setOpen(false);
                  button.current?.focus({ preventScroll: true });
                }}
                className={`w-full min-h-[44px] flex items-center gap-2.5 p-2 rounded-xl text-right ${active ? 'bg-blue-50' : 'hover:bg-slate-50'}`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-600' : 'text-slate-500'}`} />
                <span className="flex-1 min-w-0">
                  <span className={`block text-xs font-bold ${active ? 'text-blue-700' : 'text-slate-700'}`}>{o.label}</span>
                  <span className="block text-2xs text-slate-500">{o.hint}</span>
                </span>
                {active && <Check className="w-4 h-4 text-blue-600 shrink-0" />}
              </button>
            );
          })}
          <div className="border-t border-slate-100 mt-1 pt-1">
            <button
              type="button"
              role="menuitemcheckbox"
              tabIndex={-1}
              aria-checked={calm}
              onClick={() => {
                setReducedMotion(!calm);
              }}
              className={`w-full min-h-11 flex items-center gap-2.5 p-2 rounded-xl text-right ${calm ? 'bg-blue-50' : 'hover:bg-slate-50'}`}
            >
              <Waves className={`w-4 h-4 shrink-0 ${calm ? 'text-blue-600' : 'text-slate-500'}`} />
              <span className="flex-1 min-w-0">
                <span className={`block text-xs font-bold ${calm ? 'text-blue-700' : 'text-slate-700'}`}>تقليل الحركة</span>
                <span className="block text-2xs text-slate-500">إيقاف الوميض والنبض والانتقالات المتحركة</span>
              </span>
              {calm && <Check className="w-4 h-4 text-blue-600 shrink-0" />}
            </button>
            <div role="group" aria-label="مستوى الحركة" className="grid grid-cols-2 gap-1 px-1 py-1">
              {Object.entries(MOTION_LEVELS).map(([id, label]) => (
                <button key={id} type="button" role="menuitemradio" aria-checked={level === id} tabIndex={-1}
                  className="inline-flex min-h-9 items-center justify-center gap-1 rounded-lg border border-slate-200 text-xs font-bold text-slate-700 aria-checked:border-blue-600 aria-checked:bg-blue-50 aria-checked:text-blue-800 pointer-coarse:min-h-11"
                  onClick={() => setMotionLevel(id as MotionLevel)}>
                  {level === id && <Check className="size-3.5" aria-hidden/>}{label}
                </button>
              ))}
            </div>
          </div>
          <div className="border-t border-slate-100 mt-1 pt-2 px-2 pb-1" role="group" aria-label="نمط الواجهة">
            <span className="block text-xs font-bold text-slate-700 mb-1.5">نمط الواجهة</span>
            <div className="grid grid-cols-2 gap-1">
              {([
                ...UI_STYLE_OPTIONS.map(([id, style]) => ({ id, name: style.shortLabel, hint: style.description })),
                { id: 'organization', name: 'المؤسسة', hint: `حسب إعداد المؤسسة (${UI_STYLES[organizationStyle].shortLabel})` },
              ] as const).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="menuitemradio"
                  tabIndex={-1}
                  aria-checked={uiStylePref === option.id}
                  title={option.hint}
                  onClick={() => setUiStylePref(option.id)}
                  className={`min-h-11 rounded-lg border text-2xs font-bold ${uiStylePref === option.id ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'}`}
                >
                  {option.name}
                </button>
              ))}
            </div>
          </div>
          <div className="border-t border-slate-100 mt-1 pt-2 px-2 pb-1" role="group" aria-label="حجم الخط">
            <span className="block text-xs font-bold text-slate-700 mb-1.5">حجم الخط</span>
            <div className="grid grid-cols-4 gap-1">
              {TEXT_SCALES.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="menuitemradio"
                  tabIndex={-1}
                  aria-checked={scale === option.id}
                  title={option.hint}
                  onClick={() => {
                    setTextScale(option.id);
                    setScale(option.id);
                  }}
                  className={`min-h-11 rounded-lg border text-2xs font-bold ${scale === option.id ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'}`}
                >
                  {option.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
