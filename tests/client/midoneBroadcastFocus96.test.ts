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

  it('scopes select styling to Midone and preserves ticker touch targets in every theme', () => {
    const midoneCss = readRepoFile('src/styles/ui-style-midone.css');
    expect(midoneCss).toContain(":root[data-ui-style='midone'] :where(#app-main, .workspace-dialog) select:not([multiple]):not([size])");
    expect(midoneCss).toContain('appearance: none;');
    const tickerCss = readRepoFile('src/components/layout/TickerStrip.css');
    const touch = tickerCss.split('(any-pointer: coarse)')[1]?.split('@media')[0] ?? '';
    expect(touch).toMatch(/:root \.follow-strip\s*\{/);
    const control = touch.match(/\.follow-control\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(control).toMatch(/min-inline-size:\s*44px/);
    expect(control).toMatch(/\bblock-size:\s*44px/);
    expect(touch).toMatch(/\.follow-story\s*\{[^}]*min-block-size:\s*(2\.75rem|44px)/);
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

  it('observes #workspace-ai-entry reliably and offers a Midone dock-reset button', () => {
    const dockSrc = readRepoFile('src/components/aiWorkspace/AiWorkspaceDock.tsx');
    expect(dockSrc).toContain('MutationObserver');
    expect(dockSrc).toContain('useLayoutEffect');
    expect(dockSrc).toContain('createPortal(launcher, launcherSlot)');
    expect(dockSrc).toContain('aiw-launcher-dock-reset');
    expect(dockSrc).toContain('Math.hypot(dx, dy) < (isMidone ? 10 : 5)');
    expect(dockSrc).toContain('إرساء في الشريط');

    const midoneCss = readRepoFile('src/styles/ui-style-midone.css');
    expect(midoneCss).toContain(":root[data-ui-style='midone'] .aiw-launcher-dock-reset");
  });

  it('cancels a pending heartbeat when the authenticated workspace is disposed', () => {
    const hookSrc = readRepoFile('src/hooks/useChatPresence.ts');
    expect(hookSrc).toContain('window.setTimeout(send, 250)');
    expect(hookSrc).toContain('disposed = true');
    const heartbeatSection = hookSrc.slice(0, hookSrc.indexOf('export function usePeerChatPresence'));
    expect(heartbeatSection).toContain('controller?.abort()');
  });

  it('completes remaining Midone editorial, monitor, workload, cards, and graphics refinements', () => {
    const toolsBar = readRepoFile('src/components/editor/NewsBroadcastToolsBar.tsx');
    expect(toolsBar).toContain('!isMidone && <AssistantEntry />');
    expect(toolsBar).toContain('isMidone && openAssistantMode');

    const overview = readRepoFile('src/components/dashboard/OperationalOverview.tsx');
    expect(overview).toContain("activeDetail ? ` · ${activeDetail}` : ''");

    const newsFilters = readRepoFile('src/components/news/NewsListFilterControls.tsx');
    expect(newsFilters).toContain('<GregorianDateField readbackId="news-from-date-readback"');
    expect(newsFilters).toContain('aria-describedby="news-from-date-readback"');

    const guests = readRepoFile('src/views/GuestsView.tsx');
    expect(guests).toMatch(/<GregorianDateField readbackId="guest-availability-date-readback"[^>]*type="datetime-local"/);
    expect(guests).toContain('aria-describedby="guest-availability-date-readback"');
    const dateReadback = readRepoFile('src/components/common/GregorianDateReadback.tsx');
    expect(dateReadback).toContain("withTime={type === 'datetime-local'}");
    expect(dateReadback).toContain('يوم/شهر/سنة — ساعة:دقيقة');

    const newsList = readRepoFile('src/views/NewsListView.tsx');
    expect(newsList).toContain("isMidone ? 'hidden' : 'hidden sm:inline-flex'");

    const monitor = readRepoFile('src/views/MonitorRoomView.tsx');
    expect(monitor).toContain('العودة إلى النظام');
    expect(monitor).toContain('midone-studio-controls theme-fixed');

    const workload = readRepoFile('src/views/WorkloadView.tsx');
    expect(workload).toContain('headerActions?: React.ReactNode');
    expect(workload).toContain('headerActions={isMidone ? switcherBar : undefined}');

    const cards = readRepoFile('src/views/ProductionCardsView.tsx');
    expect(cards).toContain('trashLink?: React.ReactNode');

    const mediaSections = readRepoFile('src/components/media/MediaLibrarySections.tsx');
    expect(mediaSections).toContain('إدارة العواجل وشريط الجرافيك');

    const dashCss = readRepoFile('src/components/dashboard/midone-dashboard.css');
    expect(dashCss).toContain(":root[data-ui-style='midone'] .midone-offline-bar");
  });

  it('implements all 8 Stitch Broadcast Focus UI surfaces strictly scoped to Midone', () => {
    const midoneCss = readRepoFile('src/styles/ui-style-midone.css');
    expect(midoneCss).toContain("border-inline-start: 4px solid var(--midone-tab-rule);");

    const dashCss = readRepoFile('src/components/dashboard/midone-dashboard.css');
    expect(dashCss).toContain('background: var(--midone-surface);');
    expect(dashCss).toContain('border-inline-start: 4px solid var(--midone-tab-rule);');

    const newsCss = readRepoFile('src/components/news/midone-news-list.css');
    expect(newsCss).toContain('@container midone-news (max-width: 78rem)');
    expect(newsCss).toContain('[data-news-list]:not([data-custom-widths]) > thead > tr > th');

    const newsView = readRepoFile('src/views/NewsListView.tsx');
    expect(newsView).toContain('مادة في غرفة التحرير');

    const episodeView = readRepoFile('src/views/EpisodeWorkspaceView.tsx');
    expect(episodeView).toContain('ميزانية زمن الحلقة');

    const cardsView = readRepoFile('src/views/ProductionCardsView.tsx');
    expect(cardsView).toContain('أعباء المحطات');

    const onAirView = readRepoFile('src/views/OnAirView.tsx');
    expect(onAirView).toContain('midone-studio-controls theme-fixed');

    const cgStage = readRepoFile('src/components/media/MidoneCgPreviewStage.tsx');
    expect(cgStage).toContain('منصة المعاينة الآمنة (16:9)');
    expect(cgStage).toContain('معاينة محلية فقط — لا تُرسل إلى الهواء');

    const cgPilot = readRepoFile('src/components/media/GraphicsStudioDraftPilot.tsx');
    expect(cgPilot).toContain('isMidone && <MidoneCgPreviewStage template={template} />');

    const cgView = readRepoFile('src/views/CgNewsroomView.tsx');
    expect(cgView).toContain('midone-studio-controls theme-fixed space-y-3');

    const fieldMode = readRepoFile('src/components/dashboard/FieldModeDashboard.tsx');
    expect(fieldMode).toContain('border-s-4 border-s-blue-600');
  });
});
