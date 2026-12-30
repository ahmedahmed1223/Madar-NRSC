---
name: Madar NRCS (مدار)
description: Arabic RTL broadcast newsroom & programme production workspace shaped around an on-air graphics package.
colors:
  signal-petrol: "#007388"
  signal-petrol-hover: "#005f73"
  signal-petrol-bright: "#0093a7"
  signal-petrol-tint: "#ebfbfc"
  signal-petrol-border: "#ade8ee"
  signal-editorial: "#3b65a0"
  signal-olive: "#537026"
  signal-violet: "#69579a"
  broadcast-red: "#e7000b"
  broadcast-red-dark: "#c10007"
  status-done: "#009966"
  status-warning: "#e17100"
  status-error: "#ec003f"
  warm-paper: "#f7f9fa"
  quiet-panel: "#eff3f5"
  pure-card: "#ffffff"
  warm-rule: "#dfe6ea"
  strong-rule: "#cbd5dc"
  subtle-ink: "#939ca9"
  muted-ink: "#576478"
  secondary-ink: "#435066"
  body-ink: "#303d54"
  heading-ink: "#1d2840"
  deep-ink: "#0f192e"
  shell-ink: "#091317"
  night-ground: "#080e1b"
  night-surface: "#0f1727"
  night-elevated: "#171f30"
  night-rule: "#252f41"
  night-text: "#f1eee9"
  login-backdrop-petrol: "#0b2930"
typography:
  headline:
    fontFamily: "IBM Plex Sans Arabic, system-ui, -apple-system, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 700
    lineHeight: 1.55
    letterSpacing: "0em"
  title:
    fontFamily: "IBM Plex Sans Arabic, system-ui, -apple-system, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 700
    lineHeight: 1.4
    letterSpacing: "0em"
  body:
    fontFamily: "IBM Plex Sans Arabic, system-ui, -apple-system, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  label:
    fontFamily: "IBM Plex Sans Arabic, system-ui, -apple-system, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "0em"
  micro:
    fontFamily: "IBM Plex Sans Arabic, system-ui, -apple-system, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.125
    letterSpacing: "0em"
  mono:
    fontFamily: "IBM Plex Mono, ui-monospace, IBM Plex Sans Arabic, monospace"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1.25
    letterSpacing: "0em"
rounded:
  strap: "2px"
  lg: "8px"
  xl: "12px"
  2xl: "14px"
  3xl: "18px"
spacing:
  gutter-min: "12px"
  gutter-max: "32px"
  toolbar: "60px"
  touch-target: "44px"
  desktop-action: "36px"
components:
  button-primary:
    backgroundColor: "{colors.signal-petrol}"
    textColor: "{colors.pure-card}"
    typography: "{typography.label}"
    rounded: "{rounded.xl}"
    padding: "8px 16px"
    height: "40px"
  button-primary-hover:
    backgroundColor: "{colors.signal-petrol-hover}"
    textColor: "{colors.pure-card}"
  button-secondary:
    backgroundColor: "{colors.pure-card}"
    textColor: "{colors.body-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.xl}"
    padding: "8px 16px"
    height: "40px"
  nav-rail:
    backgroundColor: "{colors.shell-ink}"
    textColor: "{colors.pure-card}"
    width: "256px"
  strap-banner:
    backgroundColor: "{colors.deep-ink}"
    textColor: "{colors.warm-paper}"
    typography: "{typography.headline}"
    rounded: "{rounded.strap}"
    padding: "3px 15px 4px 10px"
  input-field:
    backgroundColor: "{colors.pure-card}"
    textColor: "{colors.deep-ink}"
    typography: "{typography.body}"
    rounded: "{rounded.xl}"
    padding: "10px 12px"
    height: "44px"
  card-panel:
    backgroundColor: "{colors.pure-card}"
    textColor: "{colors.deep-ink}"
    rounded: "{rounded.2xl}"
    padding: "16px"
---

# Design System: Madar NRCS (مدار)

<!-- Visual system of «مدار» (v7.13.0). Canonical palette tokens live in scripts/palette.mjs and scripts/generate-dark-theme.mjs; product truth lives in PRODUCT.md. -->

## Overview

**Creative North Star: "The Channel's On-Air Graphics Package"**

«مدار» places the newsroom inside the same visual identity the channel puts on air: a fixed deep-ink navigation rail like the studio's control chrome, a low-glare studio ground tuned for eight-hour day shifts and dimmed night shifts, one signal colour for action and selection, and broadcast red held back exclusively for on-air and urgent states.

Mode is strictly **Operate** across Arabic RTL desktop workstations and field reporters' phones. Layout, navigation, and controls behave like a calm, high-density work instrument; the broadcast world contributes typography, palette discipline, crisp rules, and the **lower-third strap** motif. Unified in Madar `7.13.0`, standard screen headings (`#app-main h1`) use dark ink with a 4px start-edge signal bar, primary cards and filter toolbars pair `1px` crisp borders with `rounded-2xl` geometry and subtle `shadow-2xs` surface lift, while the full ink-band `.strap` banner is reserved for explicit lower-third headings (form pages, setup wizard, tour cards, and announcements).

**Key Characteristics:**
- Arabic RTL throughout (`dir="rtl"`, logical CSS `margin-inline`/`padding-inline`/`inset-inline`) with automatic LTR switching for clocks, timecodes, emails, and URLs.
- Cool studio off-white ground (`oklch(98% 0.0035 220)`) by day and deep navy ink (`#080e1b`) by night, while the navigation rail (`oklch(16.5% 0.024 215)`) and studio/on-air surfaces stay dark ink (`theme-fixed`) in both modes.
- Single institutional signal accent (petrol `#007388` by default, with three contrast-matched institutional alternatives) and broadcast red (`#e7000b`) reserved strictly for live air, breaking news, urgent notices, and irreversible deletion.
- Harmonized broadcast corners (`2px` straps, `8px–18px` controls and containers) and crisp 1px rules with subtle `shadow-2xs` card separation.
- Zero external font or CDN requests: IBM Plex Sans Arabic and IBM Plex Mono are self-hosted via `@fontsource`.

## Colors

The palette is generated from a single source of truth in `scripts/palette.mjs` via `scripts/generate-dark-theme.mjs`, which writes `src/styles/theme-light.css` and `src/styles/theme-dark.css`. Components keep Tailwind's `slate-*` (paper and ink neutrals) and `blue-*` (institutional signal) class names so every screen updates automatically across day/night modes and institutional palettes.

### Primary
- **Signal Petrol** (`#007388` / `oklch(50.5% 0.106 213)`): Primary action buttons (`bg-blue-600`), active nav/tab pills, links, active indicators, focus rings, checkboxes, and waiting-count pills.
- **Signal Petrol Hover** (`#005f73` / `oklch(44% 0.094 215)`): Hover state for primary actions and high-contrast dialog/AI confirm actions (`bg-blue-700`).
- **Signal Petrol Bright** (`#0093a7` / `oklch(60.5% 0.115 210)`): Start-edge tab on light-mode `.strap` banners and input focus border (`--color-blue-500`).
- **Signal Petrol Tint** (`#ebfbfc` / `oklch(97.6% 0.016 205)`): Quiet active states (`bg-blue-50`), selected filter chips, active mobile bottom-nav item, and status banners.
- **Signal Petrol Border** (`#ade8ee` / `oklch(89.2% 0.06 205)`): Soft accent borders on info callouts and dark-mode `.strap` icons (`--color-blue-200`).

### Neutral
- **Studio Ground** (`oklch(98% 0.0035 220)`): Primary day page ground (`slate-50`) tuned to cool editorial clarity over full shifts.
- **Quiet Panel** (`oklch(96% 0.006 220)`): Secondary surfaces, segmented tab tracks, table header bands (`slate-100`).
- **Pure Card** (`#ffffff`): Elevated card and input fields (`bg-white`) on the studio ground; remapped to Night Surface (`#0f1727`) in dark mode.
- **Crisp Rule** (`oklch(92% 0.01 222)`): Standard panel dividers and table row hairlines (`slate-200`).
- **Strong Rule** (`oklch(86% 0.014 225)`): Form field borders and secondary button outlines (`slate-300`).
- **Subtle Ink** (`#939ca9` / `oklch(69% 0.022 258)`): Placeholder text, disabled metadata, and dark-rail secondary icons (`slate-400`).
- **Muted Ink** (`#576478` / `oklch(50% 0.036 258)`): Timestamps, helper hints, and icon controls at rest (`slate-500`).
- **Secondary Ink** (`#435066` / `oklch(43% 0.04 260)`): Secondary labels and toolbar actions (`slate-600`).
- **Body Ink** (`#303d54` / `oklch(36% 0.044 262)`): Secondary button text and dense table prose (`slate-700`).
- **Heading Ink** (`#1d2840` / `oklch(28% 0.046 264)`): Section headings and rail toggle tracks (`slate-800`).
- **Deep Ink** (`#0f192e` / `oklch(21.5% 0.044 265)`): Primary body text, screen titles, and `.strap` background (`slate-900`).
- **Shell Ink** (`oklch(16.5% 0.024 215)`): Fixed dark petrol-slate navigation rail, on-air headers, and tour overlay mask (`slate-950`).

### Broadcast & Semantic States
- **Broadcast Red** (`#e7000b` / `red-600`) & **Broadcast Red Dark** (`#c10007` / `red-700`): Reserved strictly for on-air live states, breaking news ticker/flags, urgent unread count badges, and irreversible delete confirmations.
- **Status Done** (`#009966` / `emerald-600`): Approved, published, online sync, and completed states (paired with text).
- **Status Warning** (`#e17100` / `amber-600`): Late tasks/cards, offline warnings, and pending review alerts.
- **Status Error** (`#ec003f` / `rose-600`): Blocked cards, validation failures (`aria-invalid="true"`), and rejected submissions.
- **Supplementary Category Accents**: `violet` (`#7f22fe` / `violet-600`) for department requests and `sky` (`#0084d1` / `sky-600`) for coverage diary markers.

### Institutional Palettes & Night Mode
- **Four Institutional Palettes (`src/styles/appearance-palettes.css`)**: Controlled via `[data-color-palette]` by shifting `--madar-signal-hue-offset` in OKLCH so contrast stays consistent across institutions:
  - `petrol` (default — «بترولي مدار»): offset `0`, primary `#007388`, sign-in backdrop `#0b2930`.
  - `editorial` («أزرق تحريري»): offset `+44`, primary `#3b65a0`, sign-in backdrop `#101e36`.
  - `olive` («أخضر زيتوني»): offset `-85`, primary `#537026`, sign-in backdrop `#192619`.
  - `violet` («بنفسجي حبري»): offset `+82`, primary `#69579a`, sign-in backdrop `#251b36`.
- **Night Mode (`:root.dark`)**: Ground shifts to Night Ground (`#080e1b`), cards to Night Surface (`#0f1727`), raised controls to Night Elevated (`#171f30`), rules to Night Rule (`#252f41`), and primary text to Night Text (`#f1eee9`). Accent scales mirror (`50 <-> 950`), while solid `bg-*-500/600/700/800` surfaces preserve their day fills so white button/badge text stays high-contrast. Elements carrying `.theme-fixed` (sidebar, sign-in backdrop, studio/on-air widgets) retain the dark-shell day palette in all modes.
- **Interface Style Switch (`[data-ui-style="modern" | "classic"]`):** Defaults to `modern` (7.13.0 unified Google Stitch language) with instant per-device switching in `ThemeToggle` / Device Preferences and organization default in Station Settings (`uiStyle`). Setting `data-ui-style="classic"` applies `src/styles/ui-style-classic.css` and switches structural shell/tabs/metrics components cleanly back to Madar's `7.11.1` Classic chrome across day, night, and all four palettes.

### Named Rules
**The One Signal Rule.** A single signal hue owns every primary action, active link, selected tab, focus ring, and waiting-count badge so colleagues never hesitate about which element acts.
**The Reserved Broadcast Red Rule.** Red never decorates normal UI chrome; it appears only for live air, breaking news, urgent alerts, or confirmed deletion.
**The Words-With-Color Rule.** No status colour ever stands alone; every semantic chip, dot, or alert pairs its colour with a clear Arabic status word.

## Typography

**Body & UI Font:** `IBM Plex Sans Arabic` (bundled via `@fontsource/ibm-plex-sans-arabic` weights `400`, `500`, `600`, `700`; includes `IBM Plex Sans` Latin metrics).
**Mono Font:** `IBM Plex Mono` (bundled via `@fontsource/ibm-plex-mono` weights `400`, `500`, `700`, falling back to `IBM Plex Sans Arabic` so Arabic characters inside timecode/ID strings never drop to system Courier/DejaVu).

**Character:** Crisp, high-legibility editorial grotesque paired with tabular monospace figures (`tabular-nums`) for studio clocks, bulletin rundowns, durations, and numeric badges. Root size scales to `106.25%` (`17px`) from `640px` upward and honours four per-device user text scales (`compact` `100%`, `normal` `106.25%`, `large` `118.75%`, `larger` `131.25%`), while Arabic type steps sit slightly taller than Tailwind defaults to clear diacritics and dots.

### Hierarchy
- **Headline** (`700`, `1.25rem` / `20px`, line-height `1.55` for `#app-main h1` and `1.85` for `.strap`): Screen titles and form-page titles.
- **Title** (`700`, `1.125rem` / `18px`, line-height `1.4`): Section titles, modal headings, and card headers.
- **Body** (`400`, `0.9375rem` / `15px`, line-height `1.5`, story prose `1.9`): Body copy, form fields (`max(16px, 1rem)` enforced below `40rem` to prevent mobile Safari zoom), and rich article previews.
- **Label** (`600`, `0.8125rem` / `13px`, line-height `1.25`): Dense list rows, buttons, form labels, and table controls.
- **Micro** (`500`–`700`, `0.75rem` / `12px` `text-2xs` and `0.6875rem` / `11px` `text-3xs`): Table captions, filter chips, metadata, and counters inside badges.
- **Mono** (`500`, `0.8125rem` / `13px`, tabular-nums): Station wall clock, rundown timecodes, duration totals, and audit IDs.

### Named Rules
**The Weight Ceiling Rule.** Working screens stop at weight `700` (Bold) for titles and primary CTAs; weights `800` and `900` are never used in operational UI.

## Layout

The authenticated shell (`.app-shell`) uses a right-hand dark ink navigation rail (`Sidebar`, `256px` expanded or icon-collapsed on desktop, modal drawer on `< lg`) paired with a scrolling main column (`.app-scroll` with `scrollbar-gutter: stable`).

- **Top Toolbar (`.workspace-topbar`)**: Fixed `4rem` (`64px`) minimum height (`--workspace-toolbar-height`) measured dynamically via `ResizeObserver`, wrapping groups cleanly on narrow viewports with `44px` icon targets (search/command palette `Ctrl+K`, quick create `+`, intercom chat, notification bell, theme/scale menu, keyboard shortcuts, and user account menu).
- **Open Record Tabs (`WorkspaceRecordTabs`)**: Horizontal draggable and pinnable tab strip for open stories, tasks, episodes, bulletins, and cards, with user-adjustable tab width (`128px–352px` in `WorkspaceLayoutDialog`) and one-click workspace expansion (`width: 100%`, sidebar collapsed).
- **Seven Layout Measures (`data-layout` in `src/styles/workspace.css`)**:
  - `reading`: `72rem` (notes, alerts, help, user guide, what's new — `line-height: 1.8` on prose).
  - `editorial`: `86rem` (`news-editor`, `program-detail`).
  - `overview`: `88rem` (`dashboard`).
  - `administration`: `90rem` (`settings`, `work-log-settings`, `database`, `tests`).
  - `operational`: `96rem` base, expanding to `110rem` at `80rem` (`1280px`) and `135rem` at `100rem` (`1600px`) for dense lists, tasks, and reports.
  - `broadcast`: `112rem`, expanding to `128rem` at `100rem` (breaking desk, monitor room, open bulletins, on-air, studio screen, episode workspace, wallboard).
  - `media`: `112rem`, expanding to `146rem` at `100rem` (`media`, `media-storage`, `media-archive`, `media-projects`).
  - On desktop (`>= 64rem`), users can override container width (`75%–100%`) via `--custom-workspace-width`.
- **Workspace Gutter & Rhythm**: Horizontal gutter scales fluidly (`clamp(0.75rem, 1.8vw, 2rem)`, `1rem..2rem` on wide desktops). Screen headings (`.workspace-heading`) align title and action controls on one row when space permits and wrap `.workspace-actions` cleanly on phones.
- **Dense Operational Tables**: `.workspace-dense-table` trims desktop fine-pointer row padding (`0.5rem` block, or `0.25rem` under `data-density="compact"`), while `[data-sized-table]` (`src/styles/table-sizing.css`) adds resizable column/row grips (`2.75rem` touch handles on coarse mobile pointers).
- **Mobile Navigation (`< md`)**: `MobileBottomNav` anchors up to 5 thumb-reachable destinations (`عملي`, role domain primary screen, `المراسلات`/`التكليفات`, `المهام`/`النشرات`, `سجل العمل`, plus `المزيد` to open the drawer rail) with safe-area bottom padding.
- **AI Workspace Dock (`AiWorkspaceDock`)**: Slide-over (`420px` default), compact floating card (`420px × 680px`), or fullscreen studio (`z-70`, fullscreen on `<= 760px`) launched by the draggable `.aiw-launcher` button (`z-68`, automatically raised to `calc(4.5rem + env(safe-area-inset-bottom))` on mobile so it clears `MobileBottomNav` and sticky save bars).
- **Z-Index Ladder**: `z-30..z-50` sticky bars, mobile nav, dropdowns, modals; `z-68..z-70` AI launcher and dock; `z-[100]..z-[110]` forced password change, command palette, confirmations; `z-[115]` admin announcements; `z-[120]` offline emergency shell; `z-[150]..z-[160]` blocking logout/offline prompts.
- **Print (`@media print`)**: Strips rail, topbar, tabs, and interactive controls; resets ground to `#ffffff` and ink to `#000000`, converts straps to plain bold headings, repeats `<thead>`, and prevents row page-splits.

## Elevation & Depth

Madar pairs **tonal layering and hairline rules** with subtle surface definition. Cards, filter toolbars, and tables sit cleanly on the studio ground (`oklch(98% 0.0035 220)`) using pure white surfaces (`#ffffff`), `1px` crisp borders (`oklch(92% 0.01 222)` / `oklch(86% 0.014 225)`), and whisper-quiet `shadow-2xs` separation. Deeper shadows remain reserved strictly for floating layers:
- **Floating Popovers & Modals (`.workspace-popover`)**: `var(--shadow-xl)` with a `1px` crisp border.
- **AI Workspace Dock (`.aiw-dock`)**: `0 8px 32px rgb(15 23 42 / 0.18)` against a `slate-300` border.
- **AI Floating Launcher (`.aiw-launcher`)**: `0 2px 8px rgb(15 23 42 / 0.18)`.
- **Guided Tour Spotlight (`.tour-hole`)**: `0 0 0 9999px oklch(16% 0.038 266 / 0.55), 0 0 0 2px var(--color-blue-400)`.

### Named Rules
**The Quiet Surface Rule.** Working cards and filter toolbars use clean hairline dividers and subtle `shadow-2xs` card lift rather than heavy decorative shadows; strong shadows appear exclusively on floating dialogs, popovers, drawers, and toasts.

## Shapes

Corners are harmonized across buttons, filter bars, and working cards (`src/index.css`):
- **Strap (`2px`)**: Crisp near-square lower-third bands (`.strap`).
- **`rounded-lg` (`8px`)**: Compact tags, table resize grips, dense inline controls.
- **`rounded-xl` (`12px`)**: Primary/secondary buttons, form inputs, selects, popover rows, `.workspace-popover`, active segmented tab pills.
- **`rounded-2xl` (`14px`)**: Main cards, segmented tab tracks (`FilterTabs`), consolidated filter toolbars, login container, dropdown panels.
- **`rounded-3xl` (`18px`)**: Hero studio containers and large dialogs.
- **Desktop Compact Actions (`0.45rem` / `7.2px`)**: Applied to `.workspace-actions > button/a` on `>= 64rem` fine-pointer screens.
- **Start-Edge Signal Bars**: Logical `inset -0.25rem 0 0` (`4px`) accent bars identify active rail items (`.nav-item-active`) and default page titles (`#app-main h1`), widening to `-0.375rem` (`6px`) on `.strap` banners (flipped automatically under `:dir(ltr)`).

## Components

### Page Titles & The Lower-Third Strap
- **Default Screen Title (`#app-main h1:not(.no-strap):not(.strap)`)**: Calm `22px` bold ink heading (`#0f192e`, `#f1eee9` at night) with a `4px` start-edge signal bar (`#007388`) and `0.75rem` start padding.
- **Lower-Third `.strap` Banner**: Ink band (`#0f192e`) with warm-paper text (`#fbf9f6`), `2px` radius, `box-decoration-break: clone` for multi-line titles, and a `6px` bright signal tab (`#0093a7` day, `#79d3de` night; icon `#ade8ee` night). Used explicitly on `FormPage` titles, `AnnouncementsView`, `SetupWizard`, and `TourHost` — never on cards, list rows, alerts, or buttons.
- **Opt-Out Titles (`.no-strap`)**: Used on broadcast/hero screens (`StudioScreenView`, `WallboardView`, `ProgramDetailView`).

### Buttons
- **Primary**: Signal fill (`#007388`, hover `#005f73`; or `#005f73` in modals/AI tools), white text, `12px` radius (`rounded-xl`), subtle `shadow-2xs`, `min-h-10`/`min-h-11` on touch, `12px–13px` bold/semibold. One primary CTA per header/form area.
- **Secondary**: Pure card background (`#ffffff`), `1px` crisp rule border, body-ink text (`#303d54`), hover on subtle surface (`#eff3f5`).
- **Quiet / Link**: Signal hover-ink text (`#005f73` / `text-blue-700`) for «عرض الكل», «فتح», and inline table actions.
- **Destructive**: Broadcast red fill (`#e7000b` / `#c10007`) strictly when deleting or performing an irreversible action after confirmation; red text otherwise.
- **Command Groups (`.workspace-actions`)**: `44px` (`2.75rem`) minimum height on touch/mobile (`@media (pointer: coarse)` enforces `44px × 44px` across interactive controls); refined to `36px` (`2.25rem`) height on desktop `>= 64rem` with a fine pointer.

### Badges & Counts
- **Personal Waiting Pill**: `bg-blue-600 text-white` (`#007388`) pill with `tabular-nums`, `11px` bold (`text-3xs`), placed immediately after its label or on folded rail headers (on active `bg-blue-600` buttons, badge containers shift to `bg-black/20 text-white` for contrast across all palettes).
- **Urgent / Live Pill**: Broadcast red (`#c10007` / `#e7000b`) with `ring-2 ring-white` on topbar notification count when urgent unread items exist.
- **Status Chips**: Soft semantic tint (`*-50`) with matching dark text (`*-700`/`*-800`) and a mandatory Arabic word label.

### Cards & Ruled Tables
- **Surface**: `#ffffff` (`#0f1727` night) with `1px` crisp border, `14px` (`rounded-2xl`) corners, and `shadow-2xs`.
- **Tables**: `tabular-nums` on all `th`/`td`, crisp row dividers, unobtrusive pointer-fine column/row resize grips (`opacity: 0.14` revealed on hover/focus while preserving `44px` coarse touch targets), sticky headers/bulk bars, and optional compact row density.

### Inputs & Fields
- **Rest State**: `#ffffff` surface, `1px` crisp rule border, `12px` radius (`rounded-xl`), `#0f192e` text, right-aligned RTL by default; `url`, `email`, `number`, `time`, `date`, `datetime-local`, `tel`, and `[dir="ltr"]` enforce LTR left alignment.
- **Focus State**: Removes native outline and applies `--color-blue-500` border plus a `2px` `28%` signal halo (`caret-color: var(--color-blue-600)`), except `.input-bare` inside composite command palettes.
- **Error State**: `[aria-invalid="true"]` turns border to status error (`#ec003f`).

### Navigation
- **Role-Ordered Petrol-Slate Rail**: Fixed `oklch(16.5% 0.024 215)` background regardless of day/night theme. Sections order dynamically by user role («عملي» always first with three non-collapsing visual sub-groups — المتابعة والتخطيط، التنفيذ والتنسيق، الملاحظات والتواصل — followed by the user's primary domain, and administration last except for managers). Sections fold with persisted state and always auto-open the active screen's section; collapsed headers display a summed waiting-count pill.
- **Simple vs Professional Modes**: Staff can toggle between `مبسّط` and `احترافي` modes in the rail and pin custom shortcuts via `SimpleMenuEditor`.
- **Active Rail Item (`.nav-item-active`)**: Solid institutional signal fill (`bg-blue-600 text-white shadow-xs`) paired with a `4px` start-edge bright signal indicator (`--color-blue-300`).
- **Top Toolbar & Record Tabs**: `Topbar` (`3.75rem`) integrates `غرفة AI` quick-launch pill alongside `Ctrl+K` search, notifications, intercom, theme/scale menu, and shortcuts; `WorkspaceRecordTabs` stays compact (`sm:h-9` empty, `sm:h-12` when open tabs exist).
- **Phone Drawer & Bottom Bar**: Mobile drawer uses `trapTab` focus trapping, sets `#app-main` and `MobileBottomNav` inert while open, and exposes a `44px` close button. `MobileBottomNav` marks the active tab with `bg-blue-50 text-blue-800` and a `2px` top `#007388` bar.

### AI Workspace Dock & Launcher
- **Dock (`.aiw-dock`)**: Structured sidebar/drawer/fullscreen assistant with `#102a43` orbital monogram badge, thread history drawer, model/capability controls, claim review, and RTL-safe `trapTab`.
- **Launcher (`.aiw-launcher`)**: Deep navy `#102a43` pill (`min-height: 48px`, `8px` radius, `Sparkles` + label), draggable with pointer events and positioned away from mobile navigation and editor save bars.

### Motion & Theme Switching
- **Timing.** Use the shared CSS properties in `ui-style-modern.css`. Balanced and lively presets use 120/140 ms for button feedback, 160/190 ms for tabs and menus, 190/230 ms for panels and 220/260 ms for drawers. The document direction sets the drawer entry edge. Keep text legible throughout.
- **Changes.** Use `ChangingCount` for a value that should draw attention once on change. Render the final number immediately. Preserve keys, editor focus, media position and click targets. A manual reorder moves just the affected labels. Never replay transitions for repeated snapshots or streamed text. Keep on-air command surfaces and playout outside these effects.
- **Theme switch.** Keep `.theme-transition` limited to the border color for 160 ms. Interpolating text and background together can cause low-contrast frames in WebKit.
- **Personal preferences.** Store the motion level on the workstation per database and account. Default to balanced and respect the existing reduced-motion setting for accounts without an explicit choice. Both the operating system and the reduced preset suppress movement except for a slow loading spinner. The off preset stops the spinner too. Keep the loading label accessible.

## Do's and Don'ts

### Do:
- **Do** use Tailwind's `slate-*` and `blue-*` semantic scale tokens backed by `scripts/palette.mjs` so day mode, night mode, and all four institutional palettes work seamlessly.
- **Do** preserve `44px × 44px` (`min-h-11 min-w-11`) hit targets on all touch/mobile controls, topbar icon buttons, and modal actions.
- **Do** use logical CSS properties (`ps-*`, `pe-*`, `ms-*`, `me-*`, `inset-inline-*`, `text-start`) and `tabular-nums` on every timecode, clock, table cell, and count pill.
- **Do** keep screen titles calm (`#app-main h1` with start-edge accent bar) and reserve `.strap` for form pages, setup wizard, tours, and announcements.
- **Do** verify every visual change across day mode, night mode, mobile (`390px`), and `axe-core` WCAG 2.2 AA accessibility checks.

### Don't:
- **Don't** add external Google Fonts, CDN scripts, or external icon libraries — all fonts and Lucide icons must stay bundled locally for closed newsroom networks.
- **Don't** use broadcast red (`red-*`) for ordinary buttons, badges, or decoration; reserve it for live air, breaking news, urgent alerts, and confirmed deletions.
- **Don't** add heavy or ornate drop shadows on static cards, list rows, or table containers — keep card elevation restrained to crisp rules and subtle `shadow-2xs`.
- **Don't** use font weights `800` or `900` in working screens, or place dark ink (`bg-slate-900`) buttons on light paper surfaces.
- **Don't** hand-edit `src/styles/theme-light.css` or `src/styles/theme-dark.css` directly — edit `scripts/palette.mjs` and regenerate via `node scripts/generate-dark-theme.mjs`.

## Optional Midone workspace (9.5)

Retain the existing Modern and Classic worlds as stable options. Midone is an opt-in presentation layer (default remains Modern), using Madar's existing permissions, navigation, state, data and offline behavior. It borrows Midone UI's free component vocabulary of modest layered boxes, calm workspace ground and restrained bordered/boxed rows; it borrows Ant Design's clarity for dense tables, filters, forms, tabs and active states. This is our own implementation using existing Tailwind, React and Lucide, not the licensed Pro template or a second UI dependency. Preserve all four Madar signal palettes, RTL, IBM Plex Arabic, day/night, text scaling and reduced motion. No extra external requests.

- Scope presentation rules to `:root[data-ui-style='midone']`; preserve Modern/Classic and all broadcast layouts. Use `--midone-ground`, `--midone-surface`, `--midone-rule`, `--midone-layer-shadow` and shared `midone-panel` / `midone-boxed-table` opt-ins instead of CSS duplication.
- Compact dark rail and consistent control radii. Use subtle layered panels only at genuine task boundaries, no heavy nesting or decorative motion. Clear selected-tab styling, accessible focus, per-status counters, stable tab strip and a permission-scoped overflow picker for four or more open records. For data-heavy views, keep existing column widths, filters, search, sorting, actions and permission checks; boxed rows only where they do not conflict with custom widths or timelines.
- Test native viewport width and text-scale on actual screens with synthetic fixtures. In particular verify switching from each style and back, persisted preference, dark/alternate palette, mobile menu/tabs, long titles, old PWA startup, media/roster/episode filters, and the existing editorial/broadcast behavior unchanged. No production testing of actual on-air commands.

Visual references: https://midone-ui.com/ (free library, MIT per https://midone-ui.com/templates/license/); https://ant.design/components/config-provider/ and component patterns. No commercial source copied.

Midone refinement: use a palette-tinted shell and richer signature rail, tonal chrome/section surfaces, a unified selected-row tint, and semantic dashboard exception cards with the existing amber/red/emerald meaning. Selected mobile navigation uses the same tab roles. Keep IBM Plex Sans Arabic and IBM Plex Mono bundled and unchanged. Typography improves hierarchy by weight and measured size, not by changing the typeface.

Editorial-blue Midone direction (user choice): default local `editorial`, optional follow institution, separate from the organization setting. Use an inset blue rail and connected toolbar/record tabs, status tiles and grouped operational workbenches, with IBM preserved. At desktop widths, keep the toolbar on one row when room permits; both forms of the legacy workspace and broadcast geometry and palette remain independent.
