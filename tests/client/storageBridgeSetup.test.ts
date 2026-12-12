import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

it('keeps the authenticated script download and presents safe OS-specific manual setup', async () => {
  const location = new URL('https://private-madar.example/#settings-panel-storage-connections');
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location }));
  try {
    const { apiService } = await import('../../src/services/api');
    const { INITIAL_USERS } = await import('../../src/server/seeds/mockData');
    vi.spyOn(apiService, 'getCurrentUser').mockReturnValue(INITIAL_USERS[0]);
    const { StorageSettings } = await import('../../src/components/settings/StorageSettings');
    const html = renderToStaticMarkup(createElement(StorageSettings));
    expect(html).toContain('href="/api/v1/storage/bridge/program"');
    expect(html).toContain('Node.js 20');
    expect(html).toContain('Windows PowerShell');
    expect(html).toContain('Bash');
    expect(html).toContain('Read-Host');
    expect(html).toContain('-AsSecureString');
    expect(html).toContain('read -rsp');
    expect(html).toContain('إصدار الجسر المتصل');
    expect(html).not.toContain('MADAR_URL=https://private-madar.example');
  } finally { vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});
