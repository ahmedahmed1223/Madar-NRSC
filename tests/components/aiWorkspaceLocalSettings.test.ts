import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { defaultWorkspaceCapabilities } from '../../src/shared/aiWorkspaceLocalSettings';
import { AiWorkspaceCapabilities, AiWorkspaceLocalModelCheck, AiWorkspaceLocalSettings } from '../../src/components/settings/AiWorkspaceLocalSettings';

vi.mock('../../src/services/http', () => ({ apiFetch: vi.fn() }));

describe('local Ollama model check UI', () => {
  it('does not run a check while settings load and offers no automatic status', () => {
    const html = renderToStaticMarkup(React.createElement(AiWorkspaceLocalSettings));
    expect(html).toContain('جارٍ تحميل الإعداد');
    expect(html).not.toContain('فحص الآن');
  });

  it('shows an explicit metadata-only action, progress, success, and sanitized failure states', () => {
    const props = {
      models: ['qwen3:8b'], model: 'qwen3:8b', disabled: false, busy: false, error: '', result: null,
      onModelChange: vi.fn(), onCheck: vi.fn(),
    };
    const idle = renderToStaticMarkup(React.createElement(AiWorkspaceLocalModelCheck, props));
    expect(idle).toContain('فحص الآن');
    expect(idle).toContain('لا يرسل نصًا ولا يبدأ توليدًا');
    expect(idle).not.toContain('fetch');
    expect(renderToStaticMarkup(React.createElement(AiWorkspaceLocalModelCheck, { ...props, busy: true }))).toContain('جارٍ فحص النموذج');
    expect(renderToStaticMarkup(React.createElement(AiWorkspaceLocalModelCheck, { ...props, error: 'تعذّر فحص خدمة Ollama المحلية.' }))).toContain('role="alert"');
    expect(renderToStaticMarkup(React.createElement(AiWorkspaceLocalModelCheck, { ...props,
      result: { model: 'qwen3:8b', status: 'available' as const, checkedAt: '2026-12-11T10:00:00.000Z' },
    }))).toContain('متاح محليًا');
  });

  it('labels the seven shared model controls and locks their saved choices during review', () => {
    const html = renderToStaticMarkup(React.createElement(AiWorkspaceCapabilities, {
      values: { ...defaultWorkspaceCapabilities, agents: false, personalMemory: false }, disabled: true, onChange: vi.fn(),
    }));
    expect(html).toMatch(/<fieldset[^>]*disabled=""/);
    expect(html.match(/type="checkbox"/g)).toHaveLength(7);
    expect(html.match(/checked=""/g)).toHaveLength(5);
    expect(html).toContain('قدرات النماذج المحلية والخارجية');
    expect(html).toContain('مراجعة الموظف لكل إرسال');
    for (const label of ['الذاكرة الشخصية', 'الوكلاء المتخصصون']) expect(html).toContain('<input type="checkbox"/>' + label);
  });

  it('disables the action for stale or unsaved policy', () => {
    const html = renderToStaticMarkup(React.createElement(AiWorkspaceLocalModelCheck, {
      models: ['qwen3:8b'], model: 'qwen3:8b', disabled: true, busy: false, error: '', result: null,
      onModelChange: vi.fn(), onCheck: vi.fn(),
    }));
    expect(html).toContain('احفظ تغييرات القائمة أولًا');
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });
});
