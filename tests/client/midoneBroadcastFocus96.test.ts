import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_UI_STYLE, UI_STYLES, resolveUiStyle } from '../../src/shared/uiStyle';

const readRepoFile = (relPath: string) =>
  readFileSync(new URL(`../../${relPath}`, import.meta.url), 'utf8');

describe('Madar 9.6 Midone Broadcast Focus expansion', () => {
  it('preserves Modern and Classic UI styles alongside Midone', () => {
    expect(DEFAULT_UI_STYLE).toBe('modern');
    expect(Object.keys(UI_STYLES)).toEqual(['modern', 'classic', 'midone']);
    expect(resolveUiStyle('modern')).toBe('modern');
    expect(resolveUiStyle('classic')).toBe('classic');
    expect(resolveUiStyle('midone')).toBe('midone');
  });

  it('scopes all v9.6 select, ticker, KPI, and touch refinements to Midone', () => {
    const midoneCss = readRepoFile('src/styles/ui-style-midone.css');
    expect(midoneCss).toContain(":root[data-ui-style='midone'] :where(#app-main, .workspace-dialog) select:not([multiple]):not([size])");
    expect(midoneCss).toContain('appearance: none;');
    expect(midoneCss).toContain(":root[data-ui-style='midone'] .follow-strip");
    expect(midoneCss).toContain('min-block-size: 2.75rem;');
  });

  it('fixes the active Midone news count pill bar and retains IBM Plex Mono in metric value stack', () => {
    const newsCss = readRepoFile('src/components/news/midone-news-list.css');
    expect(newsCss).toContain(".midone-news-status-tabs [role='tab'][aria-selected='true'] > span:last-child");
    expect(newsCss).toContain('background: transparent;');

    const dashCss = readRepoFile('src/components/dashboard/midone-dashboard.css');
    expect(dashCss).toContain("'IBM Plex Sans Arabic', 'IBM Plex Mono'");
    expect(dashCss).toContain('font-variant-numeric: tabular-nums;');
  });

  it('keeps daily-work refinements strictly inside Midone styles and exposes isMidone', () => {
    const dailyCss = readRepoFile('src/views/midone-daily-work.css');
    expect(dailyCss).toContain("[data-midone-daily='workload'] button.decoration-dotted");
    expect(dailyCss).toContain("[data-midone-daily='tasks'] [role='tablist'] [role='tab']");

    const hookSrc = readRepoFile('src/hooks/useUiStyle.ts');
    expect(hookSrc).toContain("isMidone: style === 'midone'");
  });

  it('observes #workspace-ai-entry reliably so the launcher docks into the topbar', () => {
    const dockSrc = readRepoFile('src/components/aiWorkspace/AiWorkspaceDock.tsx');
    expect(dockSrc).toContain('MutationObserver');
    expect(dockSrc).toContain('useLayoutEffect');
    expect(dockSrc).toContain('createPortal(launcher, launcherSlot)');
  });
});
