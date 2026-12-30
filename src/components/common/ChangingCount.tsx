import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** Show the final value immediately. Animate only the number that actually changed. */
export function ChangingCount({ value, className, children }: { value: number | string; className?: string; children?: ReactNode }) {
  const previous = useRef(value);
  const count = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = count.current;
    if (!el || previous.current === value) return;
    previous.current = value;
    if (document.documentElement.classList.contains('reduce-motion') ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches || el.closest('[data-layout="broadcast"]')) return;
    el.classList.add('madar-count-changed');
    return () => el.classList.remove('madar-count-changed');
  }, [value]);
  return <span className={className} ref={count} onAnimationEnd={event => event.currentTarget.classList.remove('madar-count-changed')}>{children ?? value}</span>;
}
