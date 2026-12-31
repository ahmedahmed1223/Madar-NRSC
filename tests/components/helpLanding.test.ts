import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { HelpView } from '../../src/views/HelpView';

let classic = false;
vi.mock('../../src/hooks/useUiStyle', () => ({ useUiStyle: () => ({ isClassic: classic }) }));
vi.mock('../../src/services/api', () => ({ apiService: { getSettings: () => ({}) } }));
vi.mock('../../src/services/rbacService', () => ({ RbacService: { hasPermission: () => false } }));
vi.mock('../../src/components/help/TourHost', () => ({ toursFor: () => [{ id: 'basics', title: 'جولة البداية', summary: 'ابدأ هنا', steps: [{ title: 'مقدمة' }] }] }));
vi.mock('../../src/components/help/AcademyView', () => ({ AcademyView: () => null }));
vi.mock('../../src/services/documents/exportDoc', () => ({ exportDocument: vi.fn() }));

function htmlFor(isClassic: boolean) {
  classic = isClassic;
  return renderToStaticMarkup(React.createElement(HelpView, { currentUser: { id: 'demo', role: 'REPORTER' } as never, articleId: 'roster', onOpenWhatsNew: vi.fn(), onOpenShortcuts: vi.fn() }));
}

describe('help landing, both styles', () => {
  it.each([false, true])('puts search before the optional tour list and offers a direct article link (%s)', (isClassic) => {
    const html = htmlFor(isClassic);
    const search = html.indexOf('id="help-search"');
    const tours = html.indexOf('aria-labelledby="help-tours-title"');
    expect(search).toBeGreaterThan(-1);
    expect(tours).toBeGreaterThan(search);
    expect(html).toContain('href="/help/roster"');
    expect(html).toContain('href="/guide"');
    expect(html).toContain('href="/help/academy"');
  });
});
