# دليل وحزمة تحسين واجهة «مدار» عبر Google Stitch

هذا الدليل مجهّز خصيصاً للإصدار **`7.11.1`** من **«مدار» (Madar NRCS)** كي تتمكن من تجربة اقتراحات **Google Stitch** فوراً — سواء عبر واجهة الويب (`stitch.google.com`) أو عبر ربط **Stitch MCP** — مع الحفاظ على قيود غرفة الأخبار العربية (RTL، خطوط محلية دون CDN، وضع نهاري وليلي، وتباين WCAG 2.2 AA).

---

## 1. الملفات الجاهزة والمحدّثة في المستودع

تم تحديث ملفات التصميم والمنتج لتطابق الكود الفعلي في `7.11.1` وتتوافق مع مواصفة **Google Stitch `DESIGN.md`**:

- **`DESIGN.md`** (في جذر المشروع): يحتوي الآن على ترويسة YAML الرسمية الخاصة بـ Stitch (ألوان HEX الدقيقة المستخرجة من `scripts/palette.mjs`، ومقياس الخطوط، والزوايا، والمسافات، ومكونات الواجهة) متبوعةً بالأقسام الثمانية القياسية التي توثق الواقع الفعلي للإصدار `7.11.1` (العناوين الهادئة ذات الشريط الجانبي مقابل `.strap` للنماذج، اللوحات اللونية الأربع، شريط تبويبات السجلات `WorkspaceRecordTabs`، شريط الجوال السفلي `MobileBottomNav`، وحوض المساعد الذكي `AiWorkspaceDock`).
- **`PRODUCT.md`**: وثيقة الحقيقة للمنتج والأدوار وسياقات التشغيل، محدّثة بشاشات التحضير وتركيز العمل وتخزين ومشاريع الوسائط وأدوات تخصيص الواجهة واللوحات المؤسسية الأربع.
- **`.impeccable/design.json`** و**`.impeccable/surfaces/src-app-tsx.md`**: ملفا المرجع التفاعلي والشرائح المعزولة المتطابقان مع `DESIGN.md`.

---

## 2. البدء السريع على `stitch.google.com` («لنرى ماذا يقترح»)

1. افتح **[stitch.google.com](https://stitch.google.com/)** وسجّل الدخول بحساب Google.
2. أنشئ مشروعاً جديداً واختر نوع المشروع: **Web** (أو **App** عند اختبار شاشة المراسل على الجوال).
3. اختر وضع التوليد: **Balanced** للحصول على أفضل توازن بين جودة التخطيط ودقة التفاصيل.
4. **ارفع ملف `DESIGN.md`** الموجود في جذر المستودع كسياق للتصميم (Design Context) في الجلسة.
   - *نصيحة اختيارية:* إذا شغّلت الموقع محلياً (`npm run dev` ثم فتح `http://localhost:3000`) يمكنك أخذ لقطة شاشة للشاشة الحالية وإرفاقها مع البرومبت لتعطي Stitch نقطة مقارنة بصرية مباشرة.
5. ابدأ أولاً بالبرومبت رقم **1** أدناه واطلب منه **اتجاهين أو ثلاثة** لتحسين التسلسل البصري، ثم استعمل برومبتات التنقيح أو بقية الشاشات.

---

## 3. البرومبتات الجاهزة للنسخ واللصق

> تم كتابة البرومبتات بالإنجليزية الواضحة (التي يعطي معها Stitch أدق التخطيطات) مع تضمين **النصوص العربية الحقيقية من واجهة «مدار»** والالتزام الصارم باتجاه **RTL** والخطوط **`IBM Plex Sans Arabic`** و**`IBM Plex Mono`**.

### البرومبت 1: استكشاف تحسين شامل للوحة الرئيسية وغلاف العمل (`AppShell + DashboardView`)

```text
Using the attached DESIGN.md for Madar NRCS (مدار), propose 2 visual refinement directions for the authenticated Arabic RTL desktop workspace (1440x900) combining the main shell and the Today Dashboard.

Strict requirements:
- Full Arabic RTL layout (dir="rtl") with IBM Plex Sans Arabic for UI and IBM Plex Mono (tabular-nums) for clocks, counters, and durations.
- Keep the channel's on-air broadcast identity: fixed deep navy ink navigation rail on the right (#0f192e), warm low-glare paper main ground (#fbf9f6), crisp white surfaces (#ffffff) separated by 1px warm rules (#e7e3dd) rather than drop shadows, signal petrol (#007388) for primary actions/selection, and broadcast red (#e7000b) strictly for critical/urgent items.
- Right navigation rail sections ordered for a news editor: "عملي" (سجل العمل، تركيز عملي، المراسلات، المهام، التكليفات، الطلبات، ملاحظاتي), "غرفة الأخبار" (الأخبار، برقيات الوكالات، غرفة المراقبة، العاجل، النشرات، القصص، أجندة التغطية), "البرامج", "الهواء والاستديو", with active item styled as a translucent band + start-edge cyan tab and personal count pills in #007388.
- Top bar (64px) on warm white/paper with: live station clock ("القدس / غزة · الأحد 13 كانون الأول · 18:15:42"), sync status ("متزامن"), quick search button ("بحث في غرفة الأخبار · Ctrl+K"), primary create dropdown ("إنشاء جديد +"), department chat icon, notification bell with badge, and appearance/account triggers.
- Open-record tabs bar below topbar ("WorkspaceRecordTabs") showing 3 pinnable tabs (e.g., "خبر: تطورات الميدان", "نشرة الثامنة", "مهمة: مونتاج التقرير").
- Main dashboard content:
  1. Calm page header with 4px start-edge petrol bar: "مساء الخير، سارة المنصور" + subtitle "المحطة الرئيسية · التحرير" and right-aligned actions ("خبر صحفي جديد" in #007388, "مهمة جديدة", "تسجيل إنجاز في سجل العمل").
  2. Compact urgent strip (soft red border/tint) ONLY if critical stories exist: "مواد بأولوية حرجة".
  3. "أعمال اليوم" / My Work panel + Editorial Review Queue ("بانتظار المراجعة") + Today's Broadcast Schedule ("نشرة الأخبار الرئيسية 20:00 — جاهزة" / "برنامج حواري 21:30").
- Bottom-left (RTL end) subtle floating launcher pill (#102a43): "مساعد مدار".

Design goal for your proposal: make the hierarchy calmer and easier to scan across an 8-hour shift—reduce border clutter, clarify focal points between personal tasks and station status, and improve spacing rhythm without turning the workspace into decorative SaaS cards.
```

---

### البرومبت 2: قائمة الأخبار وغرفة التحرير (`NewsListView` + `NewsEditorView`)

```text
Using the attached DESIGN.md for Madar NRCS (مدار), design an improved high-density Arabic RTL News Desk List screen ("الأخبار") at 1440x900 with an optional quick preview/inspector split.

Include authentic Arabic newsroom content and exact visual hierarchy:
- Page header with 4px start-edge petrol bar: title "الأخبار" and subtitle "إدارة وصياغة وتدقيق المواد الصحفية وسير عمل الاعتماد والنشر". Header actions: secondary button "الإعداد الذكي للأخبار" and single primary CTA "إنشاء خبر جديد" (#007388).
- Segmented workflow status tabs in one clean row: "الكل (42)", "مسودات (9)", "قيد المراجعة (6)", "مُعاد للتعديل (2)", "معتمد للنشر (8)", "مجدول (4)", "منشور (13)", plus subtle divider and secondary tabs "عاجل على الهواء (1)" and "أرشيف".
- Filter toolbar separated by subtle 1px top/bottom rules (#e7e3dd): search input ("بحث بالعنوان، الملخص، أو اسم المحرر..."), "أخباري فقط" checkbox, category/station/priority dropdowns, saved filters pill, and table density toggle (مريح / مضغوط).
- Dense ruled data table (flat white surface, #e7e3dd horizontal row dividers, no heavy zebra striping, tabular numbers):
  Columns: Checkbox, Title & Summary excerpt, Category, Status chip with icon+word (e.g. "قيد المراجعة" amber, "معتمد للنشر" violet, "منشور" emerald, "عاجل" red), Priority, Author/Station, Updated time (IBM Plex Mono), and inline quick actions ("فتح", "تحرير").
- Include a clean floating/sticky bulk selection bar at top when 2 rows are checked ("تم تحديد 2 · أرشفة المحدد · حذف المحدد").

Design goal: improve horizontal scannability, tighten metadata badges so titles breathe, and make status progression immediately legible at a glance.
```

---

### البرومبت 3: النشرات ورانداون الهواء (`BulletinRundownView` + `OnAirView`)

```text
Using the attached DESIGN.md for Madar NRCS (مدار), redesign the Broadcast Bulletin Rundown screen ("نشرة الثامنة المسائية") at 1440x900 for high-pressure live television production.

Include:
- Compact broadcast header: title "نشرة الثامنة المسائية" with live readiness pill ("جاهزية النشرة: لا موانع مسجلة" in emerald or "تحتاج متابعة: قصتان بانتظار الاعتماد" in amber), secondary actions ("تعديل النشرة", "تصدير حزمة الهواء", "إضافة من غرفة الأخبار"), and a prominent high-contrast "وضع الهواء" button.
- Timing strip bar in IBM Plex Mono (tabular-nums): Target Duration "30:00", Estimated Total "29:45", Variance "-00:15" (calm emerald/ink), Scheduled Air Time "20:00:00", Story Count "14 قصة", Approved "12 / 14".
- High-clarity rundown table with crisp 1px horizontal rules and subtle active row highlight:
  Columns: Order # (drag handle), Segment/Slug ("مقدمة النشرة", "تقرير ميداني — تطورات الميدان", "مداخلة مراسل بيروت", "فقرة الاقتصاد"), Format badge ("SOT", "PKG", "LIVE", "VO"), Presenter/Anchor, Editorial & Technical Approval progress ("معتمد ٢/٢" / "بانتظار رئيس التحرير"), Read Time + Total Time in IBM Plex Mono ("01:45"), and Backtime ("19:48:15").
- Show one active/cued row accented cleanly and keep broadcast red (#e7000b) strictly for "LIVE" / "على الهواء" cues—never on ordinary buttons or table chrome.

Design goal: maximize legibility under live control-room pressure—make timecodes, variances, and approval blockers readable in under 1 second while staying calm and uncluttered.
```

---

### البرومبت 4: تجربة المراسل في الميدان على الجوال (`Mobile 390px RTL`)

```text
Using the attached DESIGN.md for Madar NRCS (مدار), design the mobile field-reporter experience (390x844, Arabic RTL) on a warm paper ground (#fbf9f6).

Include:
- Compact mobile top bar: menu hamburger (44x44 touch target), station clock badge ("18:15"), quick search button, notification bell with count pill, and "+ جديد" button (#007388).
- Mobile Dashboard / My Work view with comfortable 44px minimum touch targets throughout:
  - Calm greeting header "مساء الخير، طارق حمدان · مراسل ميداني".
  - Offline/Sync readiness pill ("متزامن · مسودة واحدة محفوظة محلياً").
  - Primary card group: "مهامي وتكليفاتي اليوم" (3 scannable mobile rows with status word chips, station tag, and clear time badges).
  - Quick field actions: "تسجيل إنجاز", "رفع مادة ميدانية", "خبر عاجل".
- Fixed Mobile Bottom Navigation Bar ("MobileBottomNav") with safe-area bottom padding, 5 crisp tabs: "عملي" (active with 2px top #007388 indicator & tint #ebfbfc), "الأخبار", "المراسلات" (badge 3), "المهام" (badge 2), "سجل العمل", and "المزيد".
- Floating "مساعد مدار" launcher pill (#102a43) positioned cleanly above the bottom navigation bar on the left (RTL end) without covering list items or primary buttons.

Design goal: effortless one-thumb operation in outdoor daylight with generous touch targets, zero horizontal overflow, and crisp Arabic hierarchy.
```

---

### البرومبت 5: شاشة تسجيل الدخول (`LoginView`)

```text
Using the attached DESIGN.md for Madar NRCS (مدار), propose a refined version of the Madar Sign-In screen (1440x900 and mobile responsive, Arabic RTL).

Include:
- Full-bleed deep petrol backdrop (#0b2930) with subtle on-air orbital geometry (no generic stock photos or illustrations).
- Top-left (RTL end) theme toggle button in dark-shell style.
- Centered hero station clock above the card (Arabic date + large crisp IBM Plex Mono clock).
- Clean white card (#ffffff, 10px radius, 1px subtle border) with:
  - Header: Madar orbital icon + "مدار" + "لوحة التحكم للمنصة" + "الإصدار 7.11.1".
  - Section title: "تسجيل الدخول" + helper "استخدم بريدك المؤسسي وكلمة المرور للمتابعة."
  - LTR email input ("name@station.tv") and password input with visibility toggle (min-height 48px, 8px radius, #d4cfc7 border).
  - Checkboxes with 44px touch targets: "تذكّرني على هذا الجهاز" and "جهاز مشترك · جهّز العمل دون اتصال يدويًا".
  - Full-width primary sign-in CTA: "تسجيل الدخول" (#007388, hover #005f73).

Design goal: convey the authority and calm precision of a broadcast network control platform before sign-in, with clean spacing and zero visual clutter.
```

---

### البرومبت 6: الوضع الليلي لمناوبة المساء (Night Shift Check)

```text
Now generate the exact Night Mode twin of Screen 1 (AppShell + DashboardView) strictly following the night-mode tokens in DESIGN.md:
- Main ground: #080e1b (Night Ground)
- Card & input surface: #0f1727 (Night Surface)
- Elevated controls / table headers: #171f30 (Night Elevated)
- Hairline borders & rules: #252f41 (Night Rule)
- Primary text: #f1eee9 (Warm Paper Night Text), secondary text: #a7b2c2
- Fixed dark ink navigation rail (#0f192e) and theme-fixed studio widgets keep their dark shell appearance.
- Primary solid action buttons keep strong petrol (#007388) with crisp #ffffff text so contrast stays >= 4.5:1 (WCAG 2.2 AA).
- Any .strap banner inverts cleanly or keeps bright cyan tab (#79d3de / #ade8ee) for high legibility in dim night-shift newsrooms.

Evaluate eye strain and contrast for an editor staring at this screen during an overnight shift.
```

---

## 4. برومبتات تنقيح ومراجعة سريعة داخل Stitch

بعد أن يولّد Stitch الشاشات الأولى، لا تعد التوليد من الصفر؛ استخدم برومبتات متابعة مركّزة:

1. **تقليل الضوضاء البصرية:**
   > `Keep the exact layout and Arabic content, but remove redundant card borders and drop shadows. Use 1px warm hairline dividers (#e7e3dd) and subtle surface contrast (#fbf9f6 vs #ffffff) instead.`
2. **تدقيق التباين وإمكانية الوصول (WCAG 2.2 AA):**
   > `Audit every badge, placeholder, secondary label, and table header against WCAG 2.2 AA (4.5:1 text contrast). Darken muted metadata text to #576478 or #435066 where needed, and verify every status badge carries an explicit Arabic word.`
3. **ضبط الأرقام الجدولية واتجاه RTL:**
   > `Ensure all clocks, timecodes, durations, and badge counts use IBM Plex Mono with tabular-nums and dir="ltr" inside the RTL layout, while keeping action icons and accent bars anchored to the right (start) edge.`
4. **تجربة لوحة الألوان المؤسسية البديلة:**
   > `Keep the exact layout and structure, and preview how this screen looks under the "editorial" institutional palette (signal #3b65a0) instead of petrol (#007388).`
5. **استخراج النتيجة النهائية للدمج:**
   > `Export the updated DESIGN.md tokens and clean HTML/Tailwind layout structure for this refined screen so we can map them back to Madar's React/Tailwind components.`

---

## 5. ربط Google Stitch مباشرة مع Antigravity عبر MCP (اختياري)

إذا أردت أن يقرأ الوكيل تصاميم Stitch أو يولّد شاشات ويعدّلها مباشرة دون نسخ ولصق يدوي:

1. من داخل Google Stitch افتح **صورة الحساب ← Stitch Settings ← API Keys** وأنشئ مفتاح API جديداً.
2. في **Antigravity** افتح قائمة الخيارات (`...`) أعلى لوحة الوكيل ← **MCP Servers ← Manage MCP Servers** ثم ابحث عن **Stitch** وثبّته وأدخل مفتاح الـ API (أو أضف عنوان الخادم الرسمي `https://stitch.googleapis.com/mcp` في الإعدادات الخام).
3. أعد تشغيل الجلسة / افتح محادثة جديدة، ثم تحقق عبر الأمر: `List my Stitch projects`.
4. *(اختياري)* يمكن الاستفادة من حزمة مهارات Google Labs الرسمية [`google-labs-code/stitch-skills`](https://github.com/google-labs-code/stitch-skills) لتوليد ومزامنة `DESIGN.md`.

---

## 6. قواعد دمج مقترحات Stitch بأمان في كود «مدار»

عندما يعجبك مقترح من Google Stitch وتعود بتصدير HTML/CSS أو لقطات شاشة لتطبيقه في المستودع:

1. **تحديث الألوان من المصدر الواحد فقط:** أي تعديل على الدرجات اللونية يُكتب في [`scripts/palette.mjs`](../scripts/palette.mjs) أو [`src/styles/appearance-palettes.css`](../src/styles/appearance-palettes.css)، ثم يُولَّد ملفا الوضع النهاري والليلي عبر:
   ```bash
   node scripts/generate-dark-theme.mjs
   ```
   *(ممنوع تعديل `src/styles/theme-light.css` أو `src/styles/theme-dark.css` يدوياً).*
2. **منع الطلبات الخارجية:** تجنّب أي `<link>` أو `@import` لـ Google Fonts أو Tailwind CDN مما يولّده Stitch عادةً في ملفات HTML المصدّرة؛ «مدار» يعمل في شبكات مغلقة بخطوط `@fontsource` المحلية فقط.
3. **الالتزام بالهوامش المنطقية وسلّم الطبقات:** حوّل أي `left`/`right`/`ml`/`mr` إلى مكافئات منطقية (`start`/`end`/`ms`/`me`/`ps`/`pe`) وحافظ على سلّم `z-index` الموثق في [`src/styles/workspace.css`](../src/styles/workspace.css) وقيود اللمس `44px`.
4. **الاعتماد والتحقق قبل الدمج:** بعد أي تعديل برمجي على الواجهة، شغّل بوابة التحقق الكاملة:
   ```bash
   npm run check
   ```
   وفحوصات المتصفح + `axe-core` لـ WCAG 2.2 AA في الوضعين النهاري والليلي وعلى شاشة الجوال (`npm run test:e2e`).
