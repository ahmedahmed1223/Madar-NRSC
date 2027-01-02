import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { SettingsSectionOverview } from '../../src/components/settings/SettingsSectionOverview';
import { WorkspaceAssistantSettings, workspaceAssistantSetting } from '../../src/components/settings/WorkspaceAssistantSettings';

afterEach(() => vi.unstubAllGlobals());

it('offers independent navigation to local guidance and chat policy in AI settings', () => {
  vi.stubGlobal('localStorage', { getItem: () => null });
  const overview = (omit: string[]) => renderToStaticMarkup(createElement(SettingsSectionOverview, { section: 'ai', omit }));
  expect(overview([])).toContain('مساعد مساحة العمل');
  expect(overview(['ai-workspace-assistant'])).not.toContain('مساعد مساحة العمل');
  expect(overview(['ai-workspace-assistant'])).toContain('نماذج المحادثة');
});

const endpoint = '/api/v1/admin/ai/workspace-assistant';
const saved = { enabled: true, deploymentEnabled: true, available: true, version: 'a'.repeat(64) };
const signal = new AbortController().signal;
const reply = (data: unknown) => Response.json({ success: true, data });

it('shows no enabled switch before the admin policy is known', () => {
  const html = renderToStaticMarkup(createElement(WorkspaceAssistantSettings));
  expect(html).toContain('role="status"');
  expect(html).not.toContain('role="switch"');
});

it('binds the write to the read version and confirms it using a fresh server read', async () => {
  const updated = { ...saved, enabled: false, available: false, version: 'b'.repeat(64) };
  const fetch = vi.fn().mockResolvedValueOnce(reply(updated)).mockResolvedValueOnce(reply(updated));
  vi.stubGlobal('fetch', fetch);
  expect(await workspaceAssistantSetting(signal, saved)).toEqual(updated);
  const [[path, write], [readPath, read]] = fetch.mock.calls;
  expect([path, write.method, readPath, read.method ?? 'GET', read.cache]).toEqual([endpoint, 'PUT', endpoint, 'GET', 'no-store']);
  expect(JSON.parse(write.body)).toEqual({ enabled: false, expectedVersion: saved.version });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('rejects inconsistent, stale and deployment-disabled changes without another write', async () => {
  const updated = { ...saved, enabled: false, available: false, version: 'b'.repeat(64) };
  const fetch = vi.fn().mockResolvedValueOnce(reply(updated)).mockResolvedValueOnce(reply(saved))
    .mockResolvedValueOnce(reply({ ...saved, available: false }));
  vi.stubGlobal('fetch', fetch);
  await expect(workspaceAssistantSetting(signal, { ...saved, deploymentEnabled: false, available: false })).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  await expect(workspaceAssistantSetting(signal, saved)).rejects.toThrow();
  await expect(workspaceAssistantSetting(signal)).rejects.toThrow();
  expect(fetch.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(1);
});

it('never enables editing with a malformed or incomplete server version', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(reply({ ...saved, version: 'truncated' })));
  await expect(workspaceAssistantSetting(signal)).rejects.toThrow();
});
