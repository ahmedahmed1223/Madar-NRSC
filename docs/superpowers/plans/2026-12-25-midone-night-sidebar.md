# Midone 9.7 night navigation refinement

**Goal:** darken only the operational Midone navigation rail for sustained night work while preserving the day rail, configured accent, IBM typography, RTL controls and broadcast geometry.

**Approach:** replace palette-mixed dark backdrops with narrowly scoped neutral-charcoal surface roles (canvas, footer, separators, hover, mode plate, badge). Keep the selected plate and focus accent palette-aware. Do not replace styles shared by Modern/Classic or the broadcast shell; retain existing layout, labels, permissions and functionality.

- [x] Extend computed-color browser coverage to 320px and require an opaque near-black neutral night rail (relative luminance below .012, maximum RGB channel spread 12/255). Preserve day white, palette distinction, font, 44px mobile targets and 4.5:1 contrast for labels/icons.
- [x] Run against the 9.6 build to reproduce the lighter saturated rail.
- [x] Update locally scoped Midone dark rail roles only; rerun actual browser palette matrix and capture each editorial viewport. Verify no layout/navigation regressions with existing controls.

**Evidence:** baseline dark browser test failed on 9.6 (editorial rail relative luminance 0.03215; chroma .1843). New near-black `#101217` rail measured .006046 luminance and .02745 channel spread. Day rail remains opaque white. All 32 palette/theme/width cells and four existing broadcast/Modern/Classic regression journeys passed; desktop and 320/390/768 mobile screenshots reviewed. Isolated browser tests and Vite/server build only; no live broadcast or physical phone acceptance.
