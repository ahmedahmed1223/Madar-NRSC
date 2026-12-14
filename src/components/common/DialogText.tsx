import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/** Let a long title or description scroll without pushing actions off a short screen.
 * Only add a keyboard stop when there is actually more text to read. */
export function DialogText({ children, titleId, className = '' }: {
  children: ReactNode;
  titleId: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollable, setScrollable] = useState(false);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const update = () => setScrollable(node.scrollHeight > node.clientHeight + 1);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={ref} className={`min-w-0 overflow-y-auto overscroll-contain wrap-anywhere ${className}`}
      role={scrollable ? 'group' : undefined} aria-labelledby={scrollable ? titleId : undefined}
      tabIndex={scrollable ? 0 : undefined}>
      <div>{children}</div>
    </div>
  );
}
