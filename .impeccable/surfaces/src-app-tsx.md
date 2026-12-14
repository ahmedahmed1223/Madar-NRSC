---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: ["src/components/layout/Sidebar.tsx","src/components/layout/Topbar.tsx","src/components/layout/MobileBottomNav.tsx","src/components/layout/WorkspaceRecordTabs.tsx","src/components/aiWorkspace/AiWorkspaceDock.tsx","src/views/DashboardView.tsx"]
---

# App shell and working screens

Scope: the authenticated app of «مدار» (v7.13.0): navigation rail with structured «عملي» sub-groups, slim top bar (`3.75rem`) with `غرفة AI` launcher, slimmer open-record tab strip (`sm:h-9` empty / `sm:h-12` active), mobile bottom navigation, floating AI Workspace Dock, screen titles, and all working screens across «عملي», newsroom, rundown with runtime progress bar, programmes, and reports. Mode: Operate.

Audience and job: newsroom staff across stations doing whole shifts on large screens by day and night, and on phones in the field; each lands on their own work first and reaches the rest in one step. Physical scene: open-plan newsroom under fluorescent light and dim night shifts, monitors on for eight hours, so a cool low-glare studio ground by day and deep ink at night.

Constraints: Arabic RTL; IBM Plex Sans Arabic / Plex Mono (pinned by the client, weights 400–700); day, night and device modes; four institutional signal palettes (`petrol`, `editorial`, `olive`, `violet`); WCAG 2.2 AA; no external requests; Tailwind utility classes throughout, so the world lands through palette tokens and shared layout rules.

## Direction contract

THESIS: The newsroom works inside the channel's own on-air identity. It refuses the category default of a grey dashboard with a blue accent and a pile of equal cards: work is read as rails, tabs, and calm editorial cards, and only what is on air or urgent is red.

OWN-WORLD: Deep petrol-slate rail (`oklch(16.5% 0.024 215)`, `.theme-fixed`); cool studio off-white ground (`oklch(98% 0.0035 220)`) with crisp `222°` borders; one institutional signal hue (cyan-teal `#007388` by default, with editorial, olive, and violet alternatives) for active pills (`bg-blue-600`), actions, selection and focus; broadcast red only for live and urgent. Harmonized broadcast radii (`2px` straps, `0.5rem–1.125rem` controls/cards), 1px hairline borders with whisper-quiet `shadow-2xs` card lift, Plex Mono tabular figures for times and counts. Signature: the lower-third strap (`.strap`) with a start-edge signal tab on form titles, setup, tour cards, paired with a quiet 4px start-edge signal accent on standard `#app-main h1` working screen headings.

STORY: A colleague opens the app and sees, top of the rail, «عملي» grouped cleanly into المتابعة والتخطيط, التنفيذ والتنسيق, and الملاحظات والتواصل, then their own desk's section; the screen heading says where they are; open records stay reachable in the pinnable/draggable tab strip above; filter bars live inside unified `rounded-2xl` white cards so content stays structured without crowding. They act with the one signal action and never confuse it with an alarm.

FIRST VIEWPORT: Fixed deep rail on the right (role-ordered sections, Simple vs Professional mode toggle, folded beyond the first two domains, counts on folded headers, solid signal pill on the active item). A crisp top bar (`3.75rem`) with station clock, sync state, command search (`Ctrl+K`), `غرفة AI` quick-launch pill, compact install trigger, quick create (`+`), intercom chat, notification bell, appearance menu, keyboard shortcuts, and account menu, plus `WorkspaceRecordTabs`. On phones (`< md`), `MobileBottomNav` anchors thumb-reachable daily screens while the `.aiw-launcher` floats cleanly above it. Seven `data-layout` width tiers (`72rem` reading up to `146rem` media) and user-adjustable workspace width adapt each view to its task.

FORM: Broadcast graphics package (the on-air lower-third system) unified with modern editorial SaaS ergonomics, position 3 on the ordered list of seven; seed:3bef2b8408272966.

SIGNATURE INTERACTION: Navigating anchors the start edge: active rail items (`.nav-item-active` + `bg-blue-600`), segmented tab pills (`FilterTabs`), and screen headings share the institutional signal colour; folding a section collapses it to its header with the sum of what waits inside, while open records persist as pinnable tabs across the workspace.
