import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { SettingsNav } from '../../src/components/settings/SettingsNav';
import { OgrafStudioSettings, OgrafWorkerState } from '../../src/components/settings/OgrafStudioSettings';
import { trustedStudioAddress } from '../../src/shared/ografStudioUrl';

vi.mock('../../src/hooks/useUiStyle', () => ({ useUiStyle: () => ({ isClassic: false }) }));

it('shows Studio settings only with the management permission in full settings, including search and mobile', () => {
  const nav = (canManageOgraf: boolean, workLogOnly = false, query = '') =>
    renderToStaticMarkup(React.createElement(SettingsNav, {
      section: 'system', canManageOgraf, workLogOnly, query, onQuery: vi.fn(), onChange: vi.fn(), counts: {},
    }));
  expect(nav(false)).not.toContain('استوديو OGraf');
  expect(nav(false, false, 'OGraf')).not.toContain('استوديو OGraf');
  expect(nav(true, true)).not.toContain('استوديو OGraf');
  expect(nav(true)).toContain('<option value="ograf">استوديو OGraf</option>');
  expect(nav(true, false, 'التصديق')).toContain('استوديو OGraf');
});

it('distinguishes worker availability and never reports a successful check during loading', () => {
  const loading = renderToStaticMarkup(React.createElement(OgrafStudioSettings));
  expect(loading).toContain('جارٍ تحديث الحالة');
  expect(loading).not.toContain('جاهزة');
  expect(loading).not.toContain('حفظ إعدادات الاستوديو');
  for (const [status, message] of [
    ['unconfigured', 'لم تُجهَّز خدمة الفحص'], ['offline', 'خدمة الفحص غير متصلة'], ['ready', 'خدمة الفحص جاهزة'],
  ] as const) {
    const html = renderToStaticMarkup(React.createElement(OgrafWorkerState, { status }));
    expect(html).toContain('role="status"');
    expect(html).toContain(message);
  }
});

it('accepts a path only on the server-configured isolated HTTPS host', () => {
  const studio = 'https://studio.example.org';
  const app = 'https://news.example.org';
  const check = (url: string) => trustedStudioAddress(url, [studio], app);
  expect(check(studio)).toBe(studio + '/');
  expect(check(studio + '/design')).toBe(studio + '/design');
  expect(trustedStudioAddress(studio, [], app)).toBeUndefined();
  expect(trustedStudioAddress(app, [app], app)).toBeUndefined();
  for (const url of ['', '/data/path', 'http://studio.example.org', 'https://login@studio.example.org',
    studio + ':8443', studio + '.invalid', studio + '/?', studio + '/#', studio + '/?key=abc', studio + '/#key',
    studio + '/a b', studio + '/a\\b', studio + '/' + 'x'.repeat(2048)]) expect(check(url)).toBeUndefined();
});
