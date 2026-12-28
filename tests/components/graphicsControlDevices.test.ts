import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GraphicsControlDevices } from '../../src/components/media/GraphicsControlDevices';
import { assignGraphicsDevice, canManageGraphicsDevices, deviceTransportAllowed, listGraphicsDevices,
  registerGraphicsDevice, revokeGraphicsDevice, setGraphicsCatalogAccess, setStudioAccess, type GraphicsDevice } from '../../src/services/graphicsControlDevices';
import { RbacService } from '../../src/services/rbacService';
import type { User } from '../../src/types';

const user = { id: 'u', stationId: 'A', departmentId: 'desk', isActive: true } as User;
const device: GraphicsDevice = { id: 'dev', name: 'شاشة الكنترول', revision: 2, createdAt: '2026-01-02T00:00:00Z',
  fingerprint: 'a'.repeat(64), mode: 'lan', bulletinId: 'previous', bulletinTitle: 'النشرة الأولى' };
const selection = { bulletinId: 'current', snapshot: 'b'.repeat(64), version: 12 };
const signal = new AbortController().signal;
const root = '/api/v1/graphics-control/devices';
const at = (url: string) => vi.stubGlobal('window', { location: new URL(url) });
const rights = (permissions: string[]) => vi.spyOn(RbacService, 'hasPermission').mockImplementation((_, key) => permissions.includes(key));
const html = () => renderToStaticMarkup(createElement(GraphicsControlDevices, { user, stories: [] }));
beforeEach(() => {
  at('https://desk.example.test');
  vi.spyOn(RbacService, 'canUseModule').mockReturnValue(true);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each(['media.graphics_approve', 'system.settings'])('requires the scoped media and rundown permissions in addition to %s', role => {
  const required = [role, 'media.view', 'rundown.view'];
  rights(required);
  expect(html()).toContain('أجهزة كنترول الجرافيك');
  expect(canManageGraphicsDevices({ ...user, stationId: undefined })).toBe(false);
  expect(canManageGraphicsDevices({ ...user, departmentId: undefined })).toBe(false);
  for (const right of required) {
    rights(required.filter(r => r !== right));
    expect(html()).toBe('');
  }
  rights([...required, 'work.assigned_only']);
  expect(html()).toBe('');
  rights(required);
  for (const denied of ['bulletins', 'media']) {
    vi.mocked(RbacService.canUseModule).mockImplementation((_, module) => module !== denied);
    expect(html()).toBe('');
  }
});

it('accepts private and internet HTTPS, allowing HTTP only for loopback LAN', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  expect(deviceTransportAllowed('internet')).toBe(true);
  expect(deviceTransportAllowed('lan')).toBe(true);
  for (const origin of ['http://localhost:3333', 'http://127.0.0.1', 'http://[::1]']) {
    at(origin);
    expect(deviceTransportAllowed('lan')).toBe(true);
    await expect(registerGraphicsDevice({ ...device, mode: 'internet' }, signal)).rejects.toThrow('HTTPS');
  }
  at('http://192.168.1.2');
  await expect(registerGraphicsDevice(device, signal)).rejects.toThrow('HTTPS');
  expect(fetch).not.toHaveBeenCalled();
});

it('posts only the public registration fields and binds replacement/detach/revoke to the exact revision without temporary codes', async () => {
  const updated = { ...device, revision: 3, bulletinId: 'current' };
  const detached = { ...device, revision: 4, bulletinId: undefined, bulletinTitle: undefined };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ items: [device] }))
    .mockResolvedValueOnce(Response.json({ device })).mockResolvedValueOnce(Response.json({ device: updated }))
    .mockResolvedValueOnce(Response.json({ device: detached })).mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetch);
  expect(await listGraphicsDevices(signal)).toEqual([device]);
  const added = await registerGraphicsDevice({ ...device, name: '  ' + device.name + '  ' }, signal);
  const current = await assignGraphicsDevice(added, selection, signal);
  const free = await assignGraphicsDevice(current, null, signal);
  await revokeGraphicsDevice(free, signal);
  expect(fetch.mock.calls.map(([url, request]) => [url, request.body && JSON.parse(request.body)])).toEqual([
    [root, undefined], [root, { name: device.name, mode: 'lan', fingerprint: device.fingerprint }],
    [root + '/dev/assign', { revision: 2, ...selection }], [root + '/dev/assign', { revision: 3, bulletinId: null }],
    [root + '/dev/revoke', { revision: 4 }],
  ]);
  for (const [, request] of fetch.mock.calls) expect(request).toMatchObject({ credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
});

it('refuses invalid fingerprints, names, snapshots, aborted requests and conflicting revisions', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ error: 'تغيّر ربط الجهاز.' }, { status: 409 }));
  vi.stubGlobal('fetch', fetch);
  for (const patch of [{ name: ' ' }, { name: '<b>' }, { name: 'x'.repeat(81) }, { fingerprint: 'a'.repeat(63) }, { fingerprint: 'x'.repeat(64) }]) {
    await expect(registerGraphicsDevice({ ...device, ...patch }, signal)).rejects.toThrow('بصمة');
  }
  await expect(assignGraphicsDevice(device, { ...selection, snapshot: '' }, signal)).rejects.toThrow('نسخة النشرة');
  await expect(assignGraphicsDevice(device, selection, AbortSignal.abort())).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  await expect(assignGraphicsDevice(device, selection, signal)).rejects.toThrow('تغيّر ربط الجهاز');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('changes catalog access explicitly on the selected device revision only', async () => {
  const updated = { ...device, revision: device.revision + 1, allowCatalog: true };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ device: updated }))
    .mockResolvedValueOnce(Response.json({ device: updated }));
  vi.stubGlobal('fetch', fetch);
  const saved = await setGraphicsCatalogAccess(device, true, signal);
  expect(saved).toEqual(updated);
  expect(fetch.mock.calls[0][0]).toBe(root + '/dev/catalog-access');
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ revision: device.revision, allowCatalog: true });
  await expect(setGraphicsCatalogAccess(updated, false, signal)).rejects.toThrow('التصفّح');
});

it('saves the two studio grants together without writing catalog access, and refuses an unrelated or stale reply', async () => {
  const before = { ...device, allowCatalog: true };
  const after = { ...before, revision: 3, allowPrompter: true, allowOgraf: false };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ items: [before] }))
    .mockResolvedValueOnce(Response.json({ device: after })).mockResolvedValueOnce(Response.json({ items: [after] }));
  vi.stubGlobal('fetch', fetch);
  expect(await listGraphicsDevices(signal)).toEqual([before]);
  expect(await setStudioAccess(before, true, false, signal)).toEqual(after);
  expect(await listGraphicsDevices(signal)).toEqual([after]);
  expect(fetch.mock.calls[1][0]).toBe(root + '/dev/studio-access');
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ revision: 2, allowPrompter: true, allowOgraf: false });
  for (const patch of [{ id: 'other' }, { revision: 2 }, { fingerprint: 'f'.repeat(64) }, { allowOgraf: true },
    { allowPrompter: false }, { allowCatalog: false }]) {
    fetch.mockResolvedValueOnce(Response.json({ device: { ...after, ...patch } }));
    await expect(setStudioAccess(before, true, false, signal)).rejects.toThrow('صلاحيات الجهاز');
  }
});
