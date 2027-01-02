import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import pkg from './package.json' with { type: 'json' };
import { offlineAirManifest } from './src/build/offlineAirManifest.ts';
import { appAssetsManifest } from './src/build/appAssetsManifest.ts';
import { compactArabicCopy } from './src/build/compactArabicCopy.ts';

// Combine small modules reused by lazy screens without pulling their full
// dependency trees (including editors) into the offline air shell.
const sharedChunk = (name: string, test: RegExp) => ({
  name, test, minShareCount: 2, includeDependenciesRecursively: false,
});

// These are grouping hints, not an allow-list. New icons are still bundled
// with their consumers and both offline manifests follow the actual imports.
const iconChunk = (name: string, icons: string) => ({
  name, priority: 8, includeDependenciesRecursively: false,
  test: new RegExp(`lucide-react/dist/esm/icons/(?:${icons.trim().split(/\s+/).join('|')})\\.mjs$`),
});

export default defineConfig(() => {
  const imports = new Map<string, readonly string[]>();
  return {
    plugins: [
      {
        name: 'madar-static-imports',
        enforce: 'pre',
        generateBundle(_, bundle) {
          imports.clear();
          for (const chunk of Object.values(bundle)) {
            if (chunk.type === 'chunk') imports.set(chunk.fileName, chunk.imports);
          }
        },
      },
      {
        name: 'app-version-meta',
        transformIndexHtml(html) {
          return html.replace('</head>', `    <meta name="application-version" content="${pkg.version}" />\n  </head>`);
        },
      },
      react(),
      tailwindcss(),
      compactArabicCopy(),
      offlineAirManifest(),
      appAssetsManifest(),
    ],
    build: {
      modulePreload: {
        // A running JS host already loaded its static dependencies. Keep the
        // entry hints, CSS, dynamic imports and all genuinely new dependencies.
        resolveDependencies(url, deps, { hostType, hostId }) {
          if (hostType !== 'js' || !imports.has(hostId)) return deps;
          const loaded = new Set<string>();
          function visit(id: string) {
            if (loaded.has(id)) return;
            loaded.add(id);
            imports.get(id)?.forEach(visit);
          }
          visit(hostId);
          // import() itself requests the entry. Preload only its other dependencies.
          return deps.filter(id => id !== url && !loaded.has(id));
        },
      },
      rolldownOptions: {
        input: { app: path.resolve(import.meta.dirname, 'index.html'), offlineAir: path.resolve(import.meta.dirname, 'offline-air.html') },
        optimization: { inlineConst: true },
        output: {
          // Shared imports are repeated across many screens. Keep the named lazy
          // entries for diagnostics and the service worker's name-hash contract.
          chunkFileNames: chunk => {
            // Like the PDF tools, the encoder is optional. Don't download it
            // into every employee's offline shell. Load only on video export.
            if (chunk.isDynamicEntry && chunk.name === 'fixedVideo') return 'assets/[name]-[hash].mjs';
            return chunk.isDynamicEntry || chunk.isEntry ? 'assets/[name]-[hash].js' : 'assets/c-[hash].js';
          },
          codeSplitting: {
            groups: [
              // Keep jointly loaded modules together; 10.10 verifies identical complete route module closures.
              sharedChunk('workspace-core-coowned', /\/src\/(?:shared\/focus\.ts|services\/http\.ts|services\/sharedTerminal\.ts|shared\/workspaceRecords\.ts|services\/workspaceRecords\.ts|shared\/taskLauncherSearch\.ts|services\/dataSyncOutbox\.ts|shared\/stationTime\.ts|shared\/operationalTaskMetrics\.ts|shared\/taskReportThresholds\.ts|shared\/stations\.ts|shared\/workLogPhotography\.ts|shared\/workLogTemplates\.ts|shared\/departments\.ts|shared\/moduleAccess\.ts|services\/dataStore\.ts|shared\/passwords\.ts|shared\/accountSecurity\.ts|services\/authClient\.ts|shared\/chat\.ts|shared\/roster\.ts|shared\/workFocus\.ts|shared\/productionCenter\.ts|shared\/aiAdminUsageReport\.ts|shared\/rbac\.ts|shared\/workflowAccess\.ts|shared\/assignedWork\.ts|shared\/taskWorkflow\.ts|shared\/workLogScope\.ts|shared\/commandPalette\.ts|shared\/screens\.ts|shared\/aiHumanReview\.ts|shared\/prompterCopy\.ts|shared\/newsWorkflow\.ts|shared\/labels\.ts|services\/roleUsage\.ts|shared\/trash\.ts|services\/rbacService\.ts|services\/dialogs\.ts)$/),
              sharedChunk('news-routing-coowned', /\/src\/(?:services\/workspaceAssistant\.ts|shared\/verificationLabels\.ts|shared\/proofread\.ts|components\/editor\/FieldTool\.tsx|shared\/newsRundown\.ts|services\/newsRundown\.ts|services\/newsRundownGraphics\.ts|services\/newsWorkspace\.ts|services\/router\.ts)$/),
              sharedChunk('task-board-coowned', /\/src\/(?:shared\/(?:taskWorkloadForecast|reviewDeadlines|productionWorkQueues|workload|workDateRange)|services\/(?:workTargetAccess|taskBoard))\.ts$/),
              // Keep lock and the renderer shared. The login, offline player and
              // workspace shell otherwise need different parts of Lucide.
              iconChunk('air-icons', 'chevron-left chevron-right download maximize-2 minimize-2 pause play'),
              iconChunk('entry-icons', `
                check chevron-down circle-exclamation-point circle-question-mark copy eye eye-off house info
                key-round loader-circle log-in log-out mail monitor moon refresh-cw settings-2 shield-check
                shield-exclamation-point sun triangle-exclamation-point users waves-horizontal
              `),
              iconChunk('shell-icons', `
                archive arrow-down arrow-down-narrow-wide arrow-left arrow-left-right arrow-right arrow-up
                arrow-up-down arrow-up-left arrow-up-narrow-wide arrow-up-right at-sign bell bell-ring book-open
                book-open-text briefcase calendar calendar-clock calendar-days calendar-range chart-column
                chart-no-axes-column chart-no-axes-combined chevron-up circle-check clapperboard clipboard-list
                clock cloud-download cloud-upload ellipsis external-link file-check file-pen file-search file-text
                files film flame folder-git-2 folder-open funnel grip-horizontal grip-vertical hard-drive hash
                heading-2 highlighter image inbox italic keyboard layout-dashboard layout-grid letter-b
                link-horizontal list list-checks list-filter list-ordered list-video lock-open megaphone menu
                message-square messages-square monitor-play monitor-up newspaper notebook-pen panels-top-left
                paperclip pencil pin pin-off plus printer radio rotate-ccw rotate-ccw-clock route rss save scale
                search send settings shapes sliders-horizontal smartphone sparkles square square-check-big
                sticky-note target trash tv user-check user-cog video volume-2 volume-x wifi wifi-off workflow x
                zap
              `),
              { name: 'workspace-icons', test: /lucide-react\/dist\/esm\/icons\/(?!lock\.mjs$)/, priority: 5, includeDependenciesRecursively: false },
              { name: 'react-icons', test: /node_modules\/(lucide-react|react)\// },
              // Keep small controls used together in one request per workspace.
              // The offline air shell and individual editor entry points remain independent.
              sharedChunk('studio-downloads', /\/src\/(services|shared|components\/media)\/(studioApps|graphicsStudioNavigation|controlInstaller|controlOrigin|ografControlDownloads)\./),
              sharedChunk('rundown-checks', /\/src\/(components\/(bulletins|rundown)|shared)\/(ReadinessPanel|StoryFlagSelect|RundownSignals|rundownReadiness)\./),
              sharedChunk('rundown-graphics', /\/src\/(components\/(bulletins|rundown)|shared)\/(OgrafReadinessPanel|OgrafRundownSummary|ografRundownReadiness|ApprovedOgrafPicker)\./),
              sharedChunk('task-fields', /\/src\/components\/tasks\/(TaskCustomFieldInput|TaskWritingField|ContextualAssignmentButton)\./),
              sharedChunk('task-planning', /\/src\/shared\/(workload|taskWorkloadForecast|reviewDeadlines|productionWorkQueues)\./),
              sharedChunk('work-filters', /\/src\/(services|shared)\/(cgWork|assignmentLocation|logFilters|workLogListFilters|myWork|dailyDashboardSummaries|taskAssignmentReferences|taskPromotion)\./),
              sharedChunk('production-timing', /\/src\/(components\/planning|components\/episodes|shared)\/(bookingSchedule|visibleBroadcastSlots|coverageOverlap|broadcastArchive|asrun|stationWallTime|episodeNouns|programClassification|productionPreflight|GuestLocalTime)\./),
              sharedChunk('settings-navigation', /\/src\/(shared|hooks)\/(settingsNavigation|settingsImpact|useSettingsFormGuard)\./),
              sharedChunk('news-tools', /\/src\/(shared|components\/editor|services)\/(newsRundown|verificationLabels|FieldTool|proofread|workspaceAssistant)\./),
              sharedChunk('media-support', /\/src\/(components\/media|shared|components\/archive)\/(montageTime|montageRequests|archiveTranscriptCue|youtubeFeed|socialSources)\./),
              sharedChunk('assistant-controls', /\/src\/components\/(workspace|aiWorkspace|editor)\/(AssistantStationChecks|useLauncherClearance|AiHumanReview|ClaimReview)\./),
              sharedChunk('report-export', /\/src\/(services|shared)\/(csv|csvExport)\./),
              sharedChunk('table-controls', /\/src\/components\/common\/(SortHeader|CollectionPager|RowHighlightToggle|HierarchyOrderButtons|TableColumnFilter|SizedTable|SearchableSelect)\./),
              sharedChunk('form-controls', /\/src\/components\/common\/(WorkReminderFields|EditLeaseNotice|ProductionNameField|QueueDateRange|GregorianDateReadback|ArabicDateInput)\./),
              sharedChunk('media-controls', /\/src\/components\/media\/(OfflineMediaQueuePanel|MediaDestinations|MediaStorageControls|MediaStoragePlace|MediaEditorialPanel)\./),
              sharedChunk('list-controls', /\/src\/components\/(layout|common)\/(Highlight|Badge|ListEmptyState|ConfirmDialog|SearchHints|FilterTabs|Breadcrumbs|ChangingCount)\./),
              sharedChunk('form-hooks', /\/src\/(hooks|services)\/(useFieldIssues|useQueueFilter|useFormDraft|useEpisodeSummaries|useCompleteCollections|confirmSave)\./),
              sharedChunk('review-tools', /\/src\/(components\/editor|shared)\/(AiEditComparison|textDiff|aiReview|WorkspaceAiInsertionReview)\./),
              sharedChunk('draft-tools', /\/src\/components\/editor\/(DraftParagraphReview|DraftTextInsertion)\./),
              sharedChunk('ai-helpers', /\/src\/(shared|services)\/(aiPoints|aiEditorialPolicy|aiWorkspaceMemory|copilot|editorialStyleCheck)\./),
              sharedChunk('graphics-tools', /\/src\/(components\/bulletins|shared|services)\/(ografDefaults|ografStudioUrl|ografInstanceDraft|graphicsStudioDraftsApi)\./),
              sharedChunk('air-controls', /\/src\/(components\/onair\/(AirScriptPanel|PresenterInstruction|AirDisplayControls|RundownGap|useAirDisplayTiming|DriftIndicator)|hooks\/(useAirConnection|usePresenterPaces)|shared\/airDisplay)\./),
              sharedChunk('editor-writing', /\/src\/(services|components\/(common|editor))\/(glossary|WritingAids|TextSizeControls)\./),
              sharedChunk('report-charts', /\/src\/(shared|components\/reports)\/(cardWorkPeriod|ReportBarChart|AnalyticCharts)\./),
              sharedChunk('bulletin-files', /\/src\/(shared|services)\/(bulletinWorkbook|bulletinImport)\./),
              sharedChunk('graphics-capture', /\/src\/components\/cg\/(cgBroadcastCaptureApi|CgScreenCapture|cgApi|CgControls)\./),
              sharedChunk('linked-work', /\/src\/components\/(messages|common)\/(MessageOriginLabel|ExternalLinkPanel)\./),
              sharedChunk('navigation-actions', /\/src\/(shared|services)\/(recentSearches|navigation)\./),
              sharedChunk('calendar-rules', /\/src\/shared\/(rosterLeaves|workCalendar)\./),
            ],
          },
        },
      },
    },
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
