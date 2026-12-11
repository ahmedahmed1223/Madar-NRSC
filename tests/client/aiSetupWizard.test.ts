import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AiSetupWizard } from '../../src/components/settings/AiSetupWizard';

it('displays unresolved setup without probing the provider or implying readiness', () => {
  const navigate = vi.fn();
  const markup = renderToStaticMarkup(createElement(AiSetupWizard, {
    encrypted: undefined, generationEnabled: undefined, catalogEnabled: undefined, onOpen: navigate,
  }));
  expect(markup).toContain('dir="rtl"');
  expect(markup).toContain('aria-expanded="true"');
  expect(markup).toContain('الحالة غير معروفة');
  expect(markup).toContain('فحص عند الطلب');
  expect(markup).not.toContain('التوليد مفعّل');
  expect(markup).toContain('settings-panel-ai-providers');
  expect(navigate).not.toHaveBeenCalled();
});

it('directs an administrator to linked accounts when the vault is unavailable', () => {
  const markup = renderToStaticMarkup(createElement(AiSetupWizard, {
    encrypted: false, generationEnabled: false, catalogEnabled: true, hasUsableProvider: false, onOpen: vi.fn(),
  }));
  expect(markup).toContain('settings-panel-ai-accounts');
  expect(markup).toContain('خزنة المفاتيح تحتاج تهيئة الخادم');
  expect(markup).toContain('التوليد معطّل');
  expect(markup).not.toContain('settings-panel-ai-providers');
});

it('highlights one step when provider management is disabled and two actions open the same panel', () => {
  const markup = renderToStaticMarkup(createElement(AiSetupWizard, {
    encrypted: true, generationEnabled: false, catalogEnabled: false, hasUsableProvider: false, onOpen: vi.fn(),
  }));
  expect(markup).toContain('إدارة المزوّدين معطّلة');
  expect(markup).toContain('افتح إعدادات الخدمة');
  expect(markup.match(/checklist-row is-selected/g)).toHaveLength(1);
  expect(markup.match(/aria-controls="settings-panel-ai-service"/g)).toHaveLength(2);
});
