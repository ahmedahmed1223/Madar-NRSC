import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SourceCatalogue } from '../../src/components/settings/SourceCatalogue';
import { SourceFeedEditor } from '../../src/components/settings/SourceFeedEditor';

vi.mock('../../src/services/api', () => ({ apiService: { getUsers: () => [], getSettings: () => ({}) } }));

describe('suggested source catalogue', () => {
  it('does not configure sources and keeps the unimplemented JSON connector reference-only', () => {
    const onPrepare = vi.fn();
    const html = renderToStaticMarkup(createElement(SourceCatalogue, { disabled: false, onPrepare }));
    expect(onPrepare).not.toHaveBeenCalled();
    expect(html).toContain('https://www.ochaopt.org/updates');
    expect(html).toContain('https://www.pcbs.gov.ps/en/press-releases/');
    expect(html).toContain('https://apidoc.reliefweb.int/read/resources/reports/');
    expect(html.match(/aria-label="تعبئة نموذج إضافة /g)).toHaveLength(2);
    expect(html.match(/aria-label="نسخ رابط /g)).toHaveLength(3);
    expect(html).not.toContain('aria-label="تعبئة نموذج إضافة ReliefWeb');
  });
  it.each([['links', 'links'], [undefined, 'page']] as const)('shows the stored web reading mode %s, with a backwards-compatible default', (setting, expected) => {
    const html = renderToStaticMarkup(createElement(SourceFeedEditor, {
      source: { id: 'qa-web', name: 'اختبار', type: 'OTHER', reliabilityScore: 3, monitorTransport: 'web', feedEnabled: false, webWatchMode: setting },
      onSave: () => false, onClose: () => {},
    }));
    expect(html).toContain(`<option value="${expected}" selected`);
  });
});
