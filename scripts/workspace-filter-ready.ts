import type { Page } from '@playwright/test';
import { performance } from 'node:perf_hooks';

/** Keep the end-to-end driver clock for diagnosis. Only the browser can time
 * the input and painted result without Playwright's selector polling backoff. */
export async function measureNewsFilter(page: Page, term: string): Promise<{ms:number; driverMs:number}> {
  const input = page.getByRole('searchbox', { name: 'البحث في الأخبار', exact: true });
  const label = `لا نتائج لـ«${term}»`;
  const probe = await input.evaluateHandle((field, expected) => {
    if (!(field instanceof HTMLInputElement) || !field.closest('#app-main')) throw new Error('Missing news search field');
    let frame = 0;
    let previous: Element | null = null;
    let start = 0;
    let finish: (ms: number) => void;
    const elapsed = new Promise<number>(resolve => { finish = resolve; });
    const observer = {
      input(event: Event) {
        if (!event.isTrusted || field.value !== expected.term || frame) return;
        // Capture before React handles the input, including time spent queued.
        start = event.timeStamp;
        frame = requestAnimationFrame(observer.paint);
      },
      paint() {
        const main = field.closest('#app-main');
        let match: Element | null = null;
        if (main?.isConnected && field.value === expected.term) {
          const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
          for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            if (!text.textContent?.includes(expected.label)) continue;
            const element = text.parentElement;
            const box = element?.getBoundingClientRect();
            if (element && box?.width && box.height && getComputedStyle(element).visibility === 'visible') {
              match = element;
              break;
            }
          }
        }
        if (match && previous === match) {
          finish(performance.now() - start);
          return;
        }
        previous = match;
        frame = requestAnimationFrame(observer.paint);
      },
      dispose() {
        field.removeEventListener('input', observer.input, true);
        cancelAnimationFrame(frame);
        clearTimeout(timeout);
      },
      elapsed,
    };
    const timeout = setTimeout(() => { observer.dispose(); finish(-1); }, 30_000);
    field.addEventListener('input', observer.input, true);
    return observer;
  }, { term, label });
  try {
    const start = performance.now();
    await input.fill(term);
    await page.locator('#app-main').getByText(label, { exact: false }).first().waitFor({ state: 'visible' });
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const ms = await probe.evaluate(observer => observer.elapsed);
    if (!Number.isFinite(ms) || ms <= 0) throw new Error('News filter failed: no stable painted result after input');
    return { ms, driverMs: performance.now() - start };
  } finally {
    await probe.evaluate(observer => observer.dispose());
    await probe.dispose();
  }
}
