import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authClient } from '../../src/services/authClient';
import { OFFLINE_WORK_LOG_SESSION_COOKIE } from '../../src/shared/offlineWorkLogSession';

describe('local Work Log session during authentication checks', () => {
  const fetch = vi.fn();
  const browser = { cookie: '' };
  const localMarker = OFFLINE_WORK_LOG_SESSION_COOKIE + '=local-marker';
  const cleared = OFFLINE_WORK_LOG_SESSION_COOKIE + '=; Max-Age=0; Path=/; SameSite=Strict';

  beforeEach(() => {
    fetch.mockReset();
    browser.cookie = localMarker;
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('document', browser);
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([429, 503])('retains the local marker when an auth probe receives HTTP %i', async status => {
    fetch.mockResolvedValueOnce(Response.json({ error: 'Temporarily unavailable' }, { status }));
    await expect(authClient.fetchSession()).resolves.toBeNull();
    expect(browser.cookie).toBe(localMarker);
  });

  it('retains the local marker during a connection failure', async () => {
    fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(authClient.fetchSession()).resolves.toBeNull();
    await expect(authClient.fetchSession(true)).rejects.toThrow('Failed to fetch');
    expect(browser.cookie).toBe(localMarker);
  });

  it('clears the local marker when the server confirms there is no authenticated user', async () => {
    fetch.mockResolvedValueOnce(Response.json({ success: true, user: null }));
    await expect(authClient.fetchSession()).resolves.toBeNull();
    expect(browser.cookie).toBe(cleared);
  });

  it('clears the local marker when authentication is rejected', async () => {
    fetch.mockResolvedValueOnce(Response.json({ code: 'UNAUTHENTICATED' }, { status: 401 }));
    await expect(authClient.fetchSession()).resolves.toBeNull();
    expect(browser.cookie).toBe(cleared);
  });

  it('clears the local marker when the session requires a password change', async () => {
    fetch.mockResolvedValueOnce(Response.json({
      success: true, user: { id: 'user-id' }, permissions: [], mustChangePassword: true,
    }));
    await expect(authClient.fetchSession()).resolves.toMatchObject({ mustChangePassword: true });
    expect(browser.cookie).toBe(cleared);
  });
});
