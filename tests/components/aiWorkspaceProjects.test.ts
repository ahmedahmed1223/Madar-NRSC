import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AiWorkspaceProjects, canEditAiWorkspaceProject, type AiWorkspaceProjectsProps } from '../../src/components/aiWorkspace/AiWorkspaceProjects';
import type { AiWorkspaceProject } from '../../src/shared/aiWorkspaceProjects';

vi.mock('../../src/services/http', () => ({ apiFetch: vi.fn() }));

const base: AiWorkspaceProjectsProps = {
  userId: 'usr-4',
  users: [],
  onOpenProject: vi.fn(),
};
const project: AiWorkspaceProject = {
  id: 'ai-project-' + 'a'.repeat(64), title: 'مشروع الحلقة', description: '', scope: 'SHARED', ownerId: 'usr-4',
  stationId: 'gaza', members: [{ userId: 'usr-5', role: 'VIEWER', addedAt: '2026-12-11T10:00:00.000Z' }],
  version: 1, createdAt: '2026-12-11T10:00:00.000Z', updatedAt: '2026-12-11T10:00:00.000Z',
};

describe('AI workspace projects panel', () => {
  it('renders project creation, status, and a local-only instruction workspace without provider actions', () => {
    const html = renderToStaticMarkup(React.createElement(AiWorkspaceProjects, base));
    expect(html).toContain('aria-label="مشاريع مساحة الذكاء الاصطناعي"');
    expect(html).toContain('إنشاء مشروع');
    expect(html).toContain('جارٍ تحميل المشاريع');
    expect(html).toContain('لا تُرسل لمزوّد');
    expect(html).not.toContain('generate');
    expect(html).not.toContain('api/copilot');
  });

  it('derives instruction editing only for the owner or an editor member', () => {
    expect(canEditAiWorkspaceProject(project, 'usr-4')).toBe(true);
    expect(canEditAiWorkspaceProject(project, 'usr-5')).toBe(false);
    expect(canEditAiWorkspaceProject({ ...project, members: [{ ...project.members[0], role: 'EDITOR' }] }, 'usr-5')).toBe(true);
    expect(canEditAiWorkspaceProject(project, 'usr-9')).toBe(false);
  });
});
