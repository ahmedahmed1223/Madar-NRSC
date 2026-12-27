import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authClient } from '../../src/services/authClient';
import { setUnauthorizedHandler, withRequestDeadline } from '../../src/services/http';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  setUnauthorizedHandler(null);
  authClient.setSession(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const loggedIn = () => Response.json({ success: true, user: { id: 'new-editor' }, permissions: [] });

it('does not start a cancelled request or retain timers after a synchronous failure', async () => {
  const parent = new AbortController();
  parent.abort();
  const read = vi.fn(() => { throw new Error('before fetch'); });
  await expect(withRequestDeadline(500, read, parent.signal)).rejects.toMatchObject({name: 'AbortError'});
  expect(read).not.toHaveBeenCalled();
  await expect(withRequestDeadline(500, read, undefined, 1000)).rejects.toThrow('before fetch');
  expect(vi.getTimerCount()).toBe(0);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

it('releases a timed-out session probe even when fetch ignores abort, ignoring its late 401', async () => {
  const pending = deferred<Response>();
  const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(loggedIn());
  vi.stubGlobal('fetch', fetch);
  const unauthorized = vi.fn();
  setUnauthorizedHandler(unauthorized);
  const failed = vi.fn();
  void authClient.fetchSession(true).catch(failed);
  await vi.advanceTimersByTimeAsync(10_001);
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(failed).toHaveBeenCalledWith(expect.objectContaining({ name: 'TimeoutError' }));
  await authClient.login('editor@example.test', 'test');
  pending.resolve(Response.json({ code: 'UNAUTHENTICATED' }, { status: 401 }));
  await vi.advanceTimersByTimeAsync(0);
  expect(unauthorized).not.toHaveBeenCalled();
  expect(authClient.getSession()?.user.id).toBe('new-editor');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('times out a stuck login body without retrying the POST or accepting late credentials', async () => {
  const body = deferred<unknown>();
  const response = loggedIn();
  response.json = () => body.promise;
  const fetch = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetch);
  const failed = vi.fn();
  void authClient.login('editor@example.test', 'test').catch(failed);
  await vi.advanceTimersByTimeAsync(20_001);
  expect(failed).toHaveBeenCalledWith(expect.objectContaining({ name: 'TimeoutError' }));
  body.resolve({ success: true, user: { id: 'stale-editor' }, permissions: [] });
  await vi.advanceTimersByTimeAsync(0);
  expect(authClient.getSession()).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('cancels an unresponsive read immediately and clears both timers, even if it later rejects', async () => {
  const parent = new AbortController();
  const pending = deferred<unknown>();
  const failed = vi.fn();
  void withRequestDeadline(30_000, () => pending.promise, parent.signal, 60_000).catch(failed);
  parent.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(failed).toHaveBeenCalledWith(expect.objectContaining({ name: 'AbortError' }));
  expect(vi.getTimerCount()).toBe(0);
  pending.reject(new TypeError('Late connection failure'));
  await vi.advanceTimersByTimeAsync(60_001);
  expect(failed).toHaveBeenCalledTimes(1);
});
