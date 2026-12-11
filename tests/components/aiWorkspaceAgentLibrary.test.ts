import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AiWorkspaceAgentLibrary } from '../../src/components/aiWorkspace/AiWorkspaceAgentLibrary';

describe('AI workspace specialist selector', () => {
  it('shows an explicitly selected specialist and starter prompts without claiming automatic actions', () => {
    const html = renderToStaticMarkup(React.createElement(AiWorkspaceAgentLibrary, {
      selectedProfileId: 'researcher', allowedProfileIds: ['researcher', 'editor'], domain: 'programmes',
      onSelect: vi.fn(), onUseStarterPrompt: vi.fn(),
    }));
    expect(html).toContain('دور المساعد');
    expect(html).toContain('الباحث');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('ابدأ بطلب');
    expect(html).toContain('لا ينفذ إجراءات أو يحفظ تغييرات تلقائيًا');
  });

  it('renders no selectable profile when the server allowlist is empty', () => {
    const html = renderToStaticMarkup(React.createElement(AiWorkspaceAgentLibrary, {
      selectedProfileId: 'researcher', allowedProfileIds: [], onSelect: vi.fn(),
    }));
    expect(html).toContain('لا يتوفر دور مساعد');
    expect(html).not.toContain('aria-pressed');
  });

  it('restricts roles to the provided domain and exposes no selection button while disabled', () => {
    const html = renderToStaticMarkup(React.createElement(AiWorkspaceAgentLibrary, {
      selectedProfileId: null, allowedProfileIds: ['archivist', 'supervisor-reports'], domain: 'general', disabled: true,
      onSelect: vi.fn(),
    }));
    expect(html).toContain('المشرف والتقارير');
    expect(html).not.toContain('أمين الأرشيف');
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });
});
