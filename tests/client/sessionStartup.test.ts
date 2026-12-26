import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DataStore } from '../../src/services/dataStore';
import { authClient } from '../../src/services/authClient';
import { COLLECTIONS } from '../../src/shared/collections';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  authClient.setSession(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stalled(_url: string, { signal }: RequestInit) {
  return new Promise<Response>((_, reject) => signal!.addEventListener('abort', () =>
    reject(new DOMException('signal is aborted without reason', 'AbortError')), { once: true }));
}

const snapshot = () => Response.json({ rev: 1, dbId: 'offline-test', collections: {} });

function streamed() {
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({ start(c) { writer = c; }, cancel });
  const response = new Response(stream, { headers: { 'Content-Type': 'application/json' } });
  return { writer, cancel, response };
}

it('continues an active snapshot beyond 90 seconds and preserves Arabic split across chunks', async () => {
  const { writer, response } = streamed();
  vi.stubGlobal('fetch', vi.fn(stalled).mockResolvedValueOnce(response));
  const store = new DataStore(undefined, false);
  try {
    const result = store.start('editor').catch(error => error);
    const bytes = new TextEncoder().encode(JSON.stringify({ rev: 2, collections: {
      guests: [{ id: 'guest', v: 1, p: 0, d: { id: 'guest', fullName: 'مريم' } }],
    } }));
    const split = bytes.findIndex(b => b > 127) + 1;
    await vi.advanceTimersByTimeAsync(55_000);
    writer.enqueue(bytes.slice(0, split));
    await vi.advanceTimersByTimeAsync(55_000);
    writer.enqueue(bytes.slice(split));
    writer.close();
    expect(await result).toBeUndefined();
    expect(store.get(COLLECTIONS.guests.storageKey, [])).toMatchObject([{ fullName: 'مريم' }]);
  } finally { store.stop(); }
});

it('cancels a stalled response body after 90 idle seconds and retries without a second sign-in', async () => {
  const { writer, response, cancel } = streamed();
  const fetch = vi.fn(stalled)
    .mockResolvedValueOnce(Response.json({ success: true, user: { id: 'editor' }, permissions: [], mustChangePassword: false }))
    .mockResolvedValueOnce(response).mockResolvedValueOnce(snapshot());
  vi.stubGlobal('fetch', fetch);
  const store = new DataStore(undefined, false);
  try {
    const session = await authClient.login('name@example.test', 'test');
    const result = store.start(session.user.id).catch(error => error);
    await vi.advanceTimersByTimeAsync(20_000);
    writer.enqueue(new TextEncoder().encode('{"rev":1,'));
    await vi.advanceTimersByTimeAsync(89_000);
    expect(cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1001);
    expect(await result).toMatchObject({ name: 'TimeoutError' });
    expect(cancel).toHaveBeenCalledTimes(1);
    await store.start(session.user.id);
    expect(fetch.mock.calls.map(call => call[0])).toEqual(['/api/v1/auth/login', '/api/v1/data', '/api/v1/data']);
    expect(authClient.getSession()).toBe(session);
  } finally { store.stop(); }
});

it('caps continuous delivery at five minutes without retrying', async () => {
  const { writer, response, cancel } = streamed();
  const fetch = vi.fn(stalled).mockResolvedValueOnce(response);
  vi.stubGlobal('fetch', fetch);
  const store = new DataStore(undefined, false);
  try {
    const result = store.start('editor').catch(error => error);
    for (let i = 0; i < 4; ++i) {
      await vi.advanceTimersByTimeAsync(70_000);
      writer.enqueue(new Uint8Array([32]));
    }
    await vi.advanceTimersByTimeAsync(19_999);
    expect(cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(await result).toMatchObject({ name: 'TimeoutError' });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally { store.stop(); }
});

it('lets the first room snapshot finish on a slow link beyond the shorter live sync deadline', async () => {
  const fetch = vi.fn(stalled).mockImplementationOnce((_url, { signal }) => new Promise((resolve, reject) => {
    signal!.addEventListener('abort', () => reject(signal!.reason));
    setTimeout(() => resolve(snapshot()), 45_000);
  }));
  vi.stubGlobal('fetch', fetch);
  const store = new DataStore(undefined, false);
  try {
    const loaded = expect(store.start('editor')).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(45_001);
    await loaded;
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally { store.stop(); }
});

it('exposes a bounded timeout instead of an unlabelled browser abort and retries only the room read', async () => {
  const fetch = vi.fn(stalled);
  vi.stubGlobal('fetch', fetch);
  const store = new DataStore(undefined, false);
  try {
    const timeout = expect(store.start('editor')).rejects.toMatchObject({ name: 'TimeoutError' });
    await vi.advanceTimersByTimeAsync(90_001);
    await timeout;
    fetch.mockResolvedValueOnce(snapshot());
    await store.start('editor');
    expect(fetch.mock.calls.map(call => call[0])).toEqual(['/api/v1/data', '/api/v1/data']);
  } finally { store.stop(); }
});

it('loads a session and data on browsers missing AbortSignal.any and AbortSignal.timeout', async () => {
  vi.stubGlobal('AbortSignal', {});
  vi.stubGlobal('fetch', vi.fn(stalled).mockResolvedValueOnce(Response.json({
    success: true, user: { id: 'editor' }, permissions: [], mustChangePassword: false,
  })).mockResolvedValueOnce(snapshot()));
  const store = new DataStore(undefined, false);
  try {
    const session = await authClient.fetchSession(true);
    expect(session?.user.id).toBe('editor');
    await store.start(session!.user.id);
  } finally { store.stop(); }
});

it('retains the login timeout when a network abort interrupts JSON after receiving headers', async () => {
  const fetch = vi.fn(stalled).mockImplementationOnce((url, init) => {
    const res = Response.json({ success: true });
    res.json = () => stalled(url, init);
    return Promise.resolve(res);
  });
  vi.stubGlobal('fetch', fetch);
  const timedOut = expect(authClient.login('name@example.test', 'test')).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(20_001);
  await timedOut;
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(authClient.getSession()).toBeNull();
});

it('does not let an obsolete session probe overwrite a later successful login', async () => {
  const parent = new AbortController();
  let finish: (res: Response) => void;
  vi.stubGlobal('fetch', vi.fn(stalled)
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(Response.json({ user: { id: 'editor' }, permissions: [], mustChangePassword: false })));
  const obsolete = authClient.fetchSession(true, parent.signal);
  parent.abort();
  await authClient.login('name@example.test', 'test');
  finish!(Response.json({ success: true, user: null }));
  await obsolete;
  expect(authClient.getSession()?.user.id).toBe('editor');
});
