import { afterEach, expect, it, vi } from 'vitest';
import { watchTickerFocus, type TickerFocus } from '../../src/components/layout/tickerFocus';

const items = [{ id: 'field', title: 'متابعة مناوبة الميدان' }];

function fixture(hidden = false) {
  vi.useFakeTimers();
  const tab = Object.assign(new EventTarget(), { hidden });
  const browser = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  const network = { onLine: true };
  vi.stubGlobal('window', browser);
  vi.stubGlobal('document', tab);
  vi.stubGlobal('navigator', network);
  const reads: { signal: AbortSignal; complete: (items: TickerFocus[]) => void }[] = [];
  vi.stubGlobal('fetch', (url: string, options: RequestInit) => new Promise<Response>((resolve, reject) => {
    expect(url).toBe('/api/v1/work-focus?view=ticker');
    const signal = options.signal!;
    signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
    reads.push({ signal, complete: rows => resolve(Response.json({ items: rows })) });
  }));
  const publish = vi.fn();
  const stop = watchTickerFocus(publish);
  return {
    reads, publish, stop,
    hide(value: boolean) { tab.hidden = value; tab.dispatchEvent(new Event('visibilitychange')); },
    online(value: boolean) { network.onLine = value; browser.dispatchEvent(new Event(value ? 'online' : 'offline')); },
  };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('preserves a slow read across tab switches and polls once when a hidden tab becomes overdue', async () => {
  const { reads, publish, stop, hide } = fixture(true);
  await vi.advanceTimersByTimeAsync(180_000);
  expect(reads).toHaveLength(0);
  hide(false);
  for (let i = 0; i < 4; i++) {
    hide(true);
    await vi.advanceTimersByTimeAsync(4_000);
    hide(false);
  }
  expect(reads).toHaveLength(1);
  expect(reads[0].signal.aborted).toBe(false);
  reads[0].complete(items);
  await vi.advanceTimersByTimeAsync(0);
  expect(publish).toHaveBeenCalledExactlyOnceWith(items);
  hide(true);
  hide(false);
  await vi.advanceTimersByTimeAsync(43_999);
  expect(reads).toHaveLength(1);
  hide(true);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(reads).toHaveLength(1);
  hide(false);
  expect(reads).toHaveLength(2);
  stop();
});

it('recovers from a stalled response and stops refreshing when folded or leaving the workspace', async () => {
  const { reads, publish, stop, hide, online } = fixture();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(reads[0].signal.aborted).toBe(true);
  expect(publish).toHaveBeenCalledExactlyOnceWith([]);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(reads).toHaveLength(2);
  stop();
  expect(reads[1].signal.aborted).toBe(true);
  hide(false);
  online(true);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(reads).toHaveLength(2);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('suspends while disconnected and refreshes once immediately on reconnection', async () => {
  const { reads, publish, stop, hide, online } = fixture();
  online(false);
  expect(reads[0].signal.aborted).toBe(true);
  hide(false);
  await vi.advanceTimersByTimeAsync(180_000);
  expect(reads).toHaveLength(1);
  online(true);
  online(true);
  expect(reads).toHaveLength(2);
  reads[1].complete(items);
  await vi.advanceTimersByTimeAsync(0);
  expect(publish.mock.calls).toEqual([[[]], [items]]);
  stop();
});
