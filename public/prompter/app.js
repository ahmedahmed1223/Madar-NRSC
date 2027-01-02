// This page has no on-air actions. A reader follows a word offset, never a pixel offset.
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const limit = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const clock = () => performance.now();
  const screenKey = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  const sid = (name) => new URLSearchParams(location.hash.slice(1)).get(name);
  const fileMode = location.protocol === "file:";
  const target = fileMode ? "*" : location.origin;
  const sameOrigin = (e) => e.origin === (fileMode ? "null" : location.origin);
  const screenId = sid("screen");
  const portable =
    location.hostname === "127.0.0.1" && new URLSearchParams(location.search).get("portable") === "1";
  const icons = {
    station: "M4 4h16v16H4zM8 8h8M8 12h8M8 16h5",
    refresh: "M4 10a8 8 0 1 1 1 7M4 4v6h6",
    file: "M3 18V5h7l2 3h9v10zM7 12h9m-9 3h6",
    save: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
    monitor: "M2 4h20v13H2zM8 21h8m-4-4v4M7 9h10m-8 4h8",
    settings: "M3 6h7m4 0h7M3 12h1m4 0h13M3 18h11m4 0h3M10 4h4v4h-4zM4 10h4v4H4zM14 16h4v4h-4z",
    link: "M10 14l4-4M9 7l2-2a6 6 0 0 1 8 8l-2 2m-2 2-2 2a6 6 0 0 1-8-8l2-2",
    full: "M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
    eye: "M3 3l18 18M9 5q7-2 13 7l-3 4m-3 2Q8 21 2 12l4-5m3 3a4 4 0 0 0 5 5",
    play: "M6 3v18l15-9z",
    pause: "M7 4h3v16H7zm8 0h3v16h-3z",
    next: "M5 5v14m14-14L8 12l11 7z",
    prev: "M19 5v14M5 5l11 7-11 7z",
    restart: "M4 4v6h6M4 10a8 8 0 1 1 1 7",
    minus: "M4 12h16",
    plus: "M4 12h16m-8-8v16",
    lineUp: "m5 15 7-7 7 7",
    lineDown: "m5 9 7 7 7-7",
    close: "M6 6l12 12M6 18 18 6",
    list: "M3 6h18M3 12h18M3 18h18",
  };
  function icon(button, name, label) {
    if (button.dataset.currentIcon === name && button.title === label) return;
    button.dataset.currentIcon = name;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", icons[name]);
    svg.append(path);
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    button.replaceChildren(svg, label || "");
    if (label) {
      button.setAttribute("aria-label", label);
      button.title = label;
    }
  }
  document.querySelectorAll("[data-icon]").forEach((b) => icon(b, b.dataset.icon, b.textContent));
  document.querySelectorAll(".close").forEach((b) => (b.onclick = () => b.closest("dialog").close()));
  // Only the original interface labels and explicit UI messages may be translated.
  // Script text, titles, filenames, server data and user input never enter this map.
  const english = new Map([
    ["ملقّن مدار", "Madar Prompter"],
    ["جلسة محلية", "Local session"],
    ["من مدار", "From Madar"],
    ["تحديث الأخبار التالية", "Refresh upcoming"],
    ["النص", "Script"],
    ["إعدادات العرض", "Display settings"],
    ["مزامنة", "Sync"],
    ["شاشة المذيع", "Presenter"],
    ["الفقرات", "Stories"],
    ["ترتيب القراءة", "Reading order"],
    ["معاينة الملقن", "Prompter preview"],
    ["اختيار فقرة", "Select story"],
    ["متوقف", "Paused"],
    ["الوقت المتبقّي للفقرة وفق سرعة القراءة", "Time remaining at the current reading speed"],
    ["ملء الشاشة", "Full screen"],
    ["ملء الشاشة (F)", "Full screen (F)"],
    ["توجيه", "Cue"],
    ["إخفاء ملاحظة الفقرة", "Hide this story’s cue"],
    ["ملاحظات المذيع", "Presenter notes"],
    ["الكنترول فقط", "Controller only"],
    ["شريط مستقل على شاشة المذيع", "Separate cue on presenter displays"],
    ["توجيه مميّز قبل نص الفقرة", "Highlight the cue before the story"],
    ["إخفاء الملاحظات", "Hide all notes"],
    ["اختر طريقة عرض التوجيه في ملء الشاشة وعلى شاشات المذيع المحلية. يعود العرض إلى الكنترول فقط عند فتح نص جديد.", "Choose how cues appear in full screen and on local presenter displays. Opening another script resets this to Controller only."],
    ["اضغط F لملء الشاشة أو الخروج منه. يمكنك أيضًا النقر مرتين على شاشة المذيع.", "Press F to enter or exit full screen. You can also double-click the presenter display."],
    ["نص المذيع، اسحب أو استخدم عجلة الفأرة للتمرير", "Presenter script. Drag or scroll to move the text."],
    ["افتح نص المذيع", "Open a script"],
    ["اختر نشرة أو حلقة من مدار، أو أفلت هنا ملف TXT أو JSON لمراجعته.", "Choose a bulletin or episode from Madar, or drop a TXT or JSON file here to review it."],
    ["اختر ملف TXT أو JSON واحدًا أو أفلته هنا، ثم اضغط «فتح للقراءة».", "Choose or drop one TXT or JSON file here, then select Open script."],
    ["أفلت ملف TXT أو JSON واحدًا.", "Drop one TXT or JSON file."],
    ["أوقف القراءة وافصل المزامنة قبل إفلات الملف.", "Pause reading and disconnect sync before dropping a file."],
    ["تعذّرت قراءة الملف. اختر ملفًا نصيًا بترميز UTF-8.", "Could not read this file. Choose a UTF-8 text file."],
    ["لديك نص أو ملف قيد المراجعة. أكمل المراجعة أولًا.", "A file or pasted script is already pending. Finish reviewing it first."],
    ["تغيّرت جلسة القراءة. راجع النص قبل فتح الملف.", "The reading session changed. Review the script before opening the file."],
    ["فتح من مدار", "Open from Madar"],
    ["فتح ملف أو لصق نص", "Open file or paste text"],
    ["تثبيت الملقّن", "Install prompter"],
    ["الفقرة الحالية", "Current story"],
    ["موضع القراءة في الفقرة", "Reading position"],
    ["حجم نص المذيع", "Presenter text size"],
    ["تصغير النص (−)", "Decrease text size (−)"],
    ["تصغير النص", "Decrease text size"],
    ["أ−", "A−"],
    ["تكبير النص (+)", "Increase text size (+)"],
    ["تكبير النص", "Increase text size"],
    ["أ+", "A+"],
    ["الفقرة السابقة (→)", "Previous story (←)"],
    ["الفقرة السابقة", "Previous story"],
    ["بداية الفقرة (Home)", "Restart story (Home)"],
    ["بداية الفقرة", "Restart story"],
    ["تشغيل", "Play"],
    ["الفقرة التالية (←)", "Next story (→)"],
    ["الفقرة التالية", "Next story"],
    ["تبديل حركة النص بين الآلي واليدوي", "Switch between automatic and manual scrolling"],
    ["آلي", "Auto"],
    ["السرعة", "Speed"],
    ["إبطاء", "Slower"],
    ["تسريع", "Faster"],
    ["١٣٠ كلمة/د", "130 wpm"],
    ["حجب الشاشة", "Blank screen"],
    ["إغلاق", "Close"],
    ["إذا لم يظهر زر التثبيت، استخدم قائمة المتصفح إن كان يدعم تثبيت هذه الصفحة.", "If the install button does not appear, check your browser’s menu for an install option."],
    ["على الهاتف اختر «إضافة إلى الشاشة الرئيسية» من قائمة المتصفح أو من زر المشاركة في سفاري.", "On a phone, choose “Add to Home Screen” from the browser menu or the Share button in Safari."],
    ["على الحاسوب ابحث عن «تثبيت التطبيق» في شريط العنوان أو قائمة المتصفح. يمكنك حفظ الصفحة في المفضلة إذا غاب الخيار.", "On a computer, look for “Install app” in the address bar or browser menu. You can also bookmark the page."],
    ["يتطلب جلب النصوص من مدار اتصالًا وتسجيل دخول. لا يتضمّن التثبيت نصوص النشرات أو الحلقات.", "To get scripts from Madar, connect to the network and sign in. Installation does not include bulletin or episode scripts."],
    ["المحتوى", "Content"],
    ["نشرة أخبار", "News bulletin"],
    ["حلقة برنامج", "Program episode"],
    ["تاريخ العرض بالمحطة", "Station air date"],
    ["تحديث", "Refresh"],
    ["المتاح لحسابك", "Available to your account"],
    ["تسجيل الدخول إلى مدار", "Sign in to Madar"],
    ["سيحلّ النص الجديد محل النسخة المفتوحة وتنتهي مزامنتها. لن يتغيّر الأصل في مدار.", "The new script replaces your current copy and ends synchronization. The original in Madar stays unchanged."],
    ["فتح للقراءة", "Open script"],
    ["نسخة محلية", "Local copy"],
    ["نص الجلسة", "Session script"],
    ["استورد ملف الملقّن من نشرة أو حلقة في مدار، أو ملف نص بترميز UTF-8. تبقى النسخة في النافذة حتى إغلاقها. نزّلها للاحتفاظ بها.", "Open a Madar prompter file or a UTF-8 text file. This copy is available until the window closes. Download it to keep it."],
    ["اختيار ملف الملقّن", "Choose a script file"],
    ["أو الصق النص، مع سطر فارغ بين الفقرات", "Or paste text, leaving a blank line between stories"],
    ["تنزيل النسخة", "Download copy"],
    ["عند الاستبدال تتوقف القراءة وتنتهي المزامنة. لن تتغيّر المادة في مدار.", "Replacing the script stops scrolling and ends synchronization. The original in Madar stays unchanged."],
    ["مسافة المذيع عن الشاشة", "Distance from the presenter to the screen"],
    ["قريب", "Near"],
    ["استوديو", "Studio"],
    ["بعيد", "Far"],
    ["حجم الخط", "Font size"],
    ["عرض النص", "Text width"],
    ["تباعد الأسطر", "Line spacing"],
    ["موضع القراءة", "Reading marker"],
    ["الخط", "Font"],
    ["وطن", "Al Watan"],
    ["النظام", "System"],
    ["أبيض", "White"],
    ["عاجي", "Ivory"],
    ["أصفر", "Yellow"],
    ["المؤشر", "Marker"],
    ["سهمان", "Arrows"],
    ["سطر مظلّل", "Highlight"],
    ["مخفي", "Hidden"],
    ["خط عريض", "Bold"],
    ["السماح للمذيع بتحريك النص على شاشة العرض المحلية", "Allow the presenter to scroll on the local display"],
    ["للجلسة الحالية فقط. استخدم السحب أو العجلة، والمسافة للتشغيل والإيقاف. في الوضع اليدوي ينقلك السهمان ↑ و↓ سطرًا سطرًا.", "For this session only. Drag or scroll to move the text. Space starts or pauses scrolling. In manual mode, ↑ and ↓ move one line at a time."],
    ["الانتقال تلقائيًا إلى الفقرة التالية", "Advance to the next story automatically"],
    ["عكس شاشة المذيع أفقيًا للزجاج", "Mirror the presenter display horizontally for glass"],
    ["عكس شاشة المذيع رأسيًا", "Flip the presenter display vertically"],
    ["المرآة تخص شاشات المذيع المحلية. اضغط مرتين على شاشة المذيع لملء الشاشة.", "Mirroring applies to local presenter displays. Double-click the presenter display for full screen."],
    ["اختصارات التحكم", "Keyboard shortcuts"],
    ["مسافة للتشغيل والإيقاف، وM لتبديل حركة النص. ↑ و↓ للسرعة أو للتحريك اليدوي. ← للفقرة التالية و→ للسابقة. اسحب النص أو حرّك العجلة لضبط السطر. يتوقف التمرير الآلي عند السحب.", "Space starts or pauses scrolling. M changes scrolling mode. ↑ and ↓ change speed or move one line. → goes to the next story and ← to the previous one. Drag or scroll to adjust your position. Dragging pauses automatic scrolling."],
    ["تم", "Done"],
    ["استعادة إعدادات المصنع", "Factory reset"],
    ["تخطيطات محفوظة", "Saved layouts"],
    ["اختر تخطيطًا", "Choose a layout"],
    ["تطبيق على الشاشات", "Apply to displays"],
    ["تعيين افتراضي", "Set default"],
    ["إلغاء الافتراضي", "Clear default"],
    ["حذف", "Delete"],
    ["تأكيد الحذف", "Confirm delete"],
    ["اسم التخطيط الجديد", "New layout name"],
    ["حفظ الحالي", "Save current"],
    ["تُحفظ إعدادات العرض والسرعة والكنترول على هذا الجهاز. لا يُحفظ النص أو إذن المذيع. يبدأ التخطيط الافتراضي مع الجلسة التالية.", "Display, speed and controller settings stay on this device. Scripts and presenter permissions are excluded. The default layout opens next session."],
    ["إخفاء قائمة الفقرات لتوسيع المعاينة", "Hide the story list for a wider preview"],
    ["لا توجد تخطيطات بعد", "No layouts yet"],
    ["اكتب اسمًا مختلفًا من ١ إلى ٣٦ حرفًا.", "Enter a unique name of 1 to 36 characters."],
    ["يمكن حفظ ثمانية تخطيطات. احذف أحدها أولًا.", "You can save eight layouts. Delete one first."],
    ["أوقف القراءة وافصل المزامنة قبل التطبيق.", "Pause reading and disconnect sync before applying."],
    ["تم تطبيق التخطيط.", "Layout applied."],
    ["تمت استعادة إعدادات المصنع. بقيت التخطيطات المحفوظة.", "Factory settings restored. Saved layouts retained."],
    ["تعذّر الحفظ على هذا الجهاز. التغييرات لهذه الجلسة فقط.", "Could not save on this device. Changes apply to this session only."],
    ["مزامنة القراءة", "Sync reading"],
    ["على الجهاز نفسه افتح «شاشة المذيع» واسحبها للشاشة الثانية. يمكنك فتح أكثر من شاشة.", "On this computer, open Presenter and drag the window to a second monitor. You can open multiple displays."],
    ["لجهاز آخر سجّل الدخول إلى مدار في المحطة نفسها وافتح نسخة النص ذاتها. تنتقل حالة القراءة والموضع والسرعة مع بصمة النسخة. يبقى النص على جهازك.", "On another device, sign in to Madar at the same station and open the same script. The reading state, position, speed and script fingerprint are shared. The text stays on your device."],
    ["بدء مشاركة الموضع", "Share position"],
    ["قطع الاتصال", "Disconnect"],
    ["معرّف الجلسة الخاصة", "Private session ID"],
    ["متابعة كمذيع", "Follow as presenter"],
    ["نسخ المعرّف", "Copy ID"],
    ["يستطيع القارئ المتصل فتح شاشة المذيع دون التحكم في الجلسة. عند فقد الاتصال يتجمّد النص.", "A connected presenter can open a display without controlling the session. The script freezes if the connection is lost."],
    ["اختر ملف ملقّن مدار الصحيح. الحد ٥٠٠ فقرة ونصف مليون حرف.", "Choose a valid Madar prompter file with up to 500 stories and 500,000 characters."],
    ["فقرة ", "Story "],
    ["حجم الخط في هذه المعاينة ", "Preview font size: "],
    [" بكسل", " px"],
    ["المعاينة هنا ", "Preview size: "],
    [" بكسل. تتكيّف كل شاشة مع مساحتها حتى الحجم المطلوب.", " px. Each display fits the text up to the selected size."],
    ["يدوي", "Manual"],
    ["التالي · ", "Next · "],
    ["محجوب", "Blank"],
    ["يقرأ الآن", "Reading"],
    ["انتهت الفقرة", "Story ended"],
    ["سطر تالٍ", "Next line"],
    ["إيقاف", "Pause"],
    ["السطر السابق", "Previous line"],
    ["السطر التالي", "Next line"],
    ["إظهار النص", "Show text"],
    ["سطر بسطر", "Line by line"],
    [" كلمة/د", " wpm"],
    ["افصل مزامنة الجهازين قبل التحديث", "Disconnect synced devices before refreshing"],
    ["تحديث الأخبار التالية دون تغيير الفقرة الحالية", "Refresh upcoming stories without changing the current one"],
    ["تغيّر ترتيب الفقرات حتى موضع القراءة. بقي النص كما هو. افتح النشرة مجددًا لمراجعة الترتيب.", "The order changed before or at the current story. The script is unchanged. Reopen the bulletin to review it."],
    ["لا تغييرات في الأخبار التالية.", "No changes to upcoming stories."],
    ["حُدّثت الأخبار التالية. بقيت الفقرة الحالية كما هي.", "Upcoming stories updated. The current story is unchanged."],
    ["تعذّر فتح ملء الشاشة في هذا المتصفح.", "This browser could not enter full screen."],
    ["شاشات العرض · ", "Displays · "],
    ["يمكن فتح ثماني شاشات مذيع. أغلق شاشة قبل فتح أخرى.", "Up to eight presenter displays are supported. Close one before opening another."],
    ["اسمح بالنوافذ المنبثقة لفتح شاشة المذيع.", "Allow pop-ups to open the presenter display."],
    ["الربط بين الأجهزة متاح من نسخة الويب في مدار عبر اتصال آمن. يعمل البرنامج المحمول على شاشات هذا الكمبيوتر.", "To connect devices, open Madar on the web over HTTPS. The portable app supports displays on this computer."],
    ["افتح نصًا أولًا لربط الأجهزة.", "Open a script before connecting devices."],
    ["تحقق من دخولك وصلاحية الملقّن في هذه المحطة.", "Check your sign-in and prompter permissions at this station."],
    ["انتهت الجلسة أو اختلفت نسخة النص. افتح النص المطابق ثم أعد الربط.", "Session expired or scripts differ. Open the same script and reconnect."],
    ["توقفت المزامنة. أعد الربط عند عودة الاتصال.", "Sync stopped. Reconnect when the network is available."],
    ["تعذّر الاتصال", "Connection failed"],
    ["مشاركة الموضع", "Sharing position"],
    ["متصل بالكنترول", "Connected to controller"],
    ["الصق معرّف الجلسة من شاشة الكنترول.", "Paste the session ID from the controller."],
    ["جارٍ الربط…", "Connecting…"],
    ["لم يبدأ الربط. راجع اتصالك بمدار.", "Could not start sync. Check your connection to Madar."],
    ["ثبّت ملقّن مدار لفتحه مباشرة من جهازك.", "Install Madar Prompter to open it directly on your device."],
    ["تم تثبيت ملقّن مدار.", "Madar Prompter installed."],
    ["وافق المتصفح على الطلب. انتظر اكتمال التثبيت على جهازك.", "Your browser accepted the request. Wait for installation to finish on your device."],
    ["لم يكتمل التثبيت. يمكنك الاستمرار من المتصفح.", "Installation did not finish. You can keep using the browser."],
    ["تعذّر فتح نافذة التثبيت. جرّب قائمة المتصفح.", "Could not open the install prompt. Try your browser menu."],
    ["الملقّن مفتوح بالفعل في نافذة تطبيق مستقلة.", "The prompter is already open as a standalone app."],
    ["سجّل الدخول إلى مدار ثم أعد التحديث.", "Sign in to Madar and refresh."],
    ["لا تتوفر صلاحية قراءة هذه النشرة.", "You do not have permission to read this bulletin."],
    ["النشرة أو النص المعتمد غير متاح.", "The bulletin or approved script is unavailable."],
    ["طلبات كثيرة. انتظر قليلًا ثم أعد التحديث.", "Too many requests. Wait a moment and refresh."],
    ["تعذّر تحديث الأخبار التالية.", "Could not refresh upcoming stories."],
    [" بقي النص كما هو.", " The script is unchanged."],
    ["اضغط تحديث لعرض القائمة.", "Select Refresh to load the list."],
    ["جارٍ جلب النص…", "Loading script…"],
    ["جارٍ جلب القائمة…", "Loading list…"],
    ["يمكنك تحديث الأخبار التالية أثناء القراءة.", "You can update upcoming stories while reading."],
    ["افتح النص مجددًا عند تعديله في مدار.", "Reopen the script after editing it in Madar."],
    ["لا توجد مواد متاحة لهذا التاريخ. جرّب يومًا آخر أو افتح نسخة محلية.", "Nothing is available on this date. Try another date or open a local copy."],
    ["سجّل الدخول إلى مدار في المتصفح ثم اضغط تحديث.", "Sign in to Madar in your browser, then select Refresh."],
    ["لا تسمح صلاحياتك بفتح هذا النص. راجع المحطة وصلاحيات الملقّن.", "You cannot open this script. Check your station and prompter permissions."],
    ["المادة غير متاحة أو لا يوجد نص معتمد للقراءة. حدّث القائمة.", "This item is unavailable or has no approved script. Refresh the list."],
    ["طلبات كثيرة. انتظر قليلًا ثم أعد المحاولة.", "Too many requests. Wait a moment and try again."],
    ["تعذّر جلب البيانات من مدار. تحقّق من الاتصال أو افتح نسخة محلية.", "Could not reach Madar. Check your connection or open a local copy."],
    ["تعذّر حفظ إعدادات العرض على الجهاز. تبقى فعّالة لهذه الجلسة.", "Could not save display settings on this device. They still apply to this session."],
    ["جارٍ تحميل التخطيطات…", "Loading layouts…"],
    ["تعذّر التحقق من الإعدادات المحفوظة. التغييرات لهذه الجلسة فقط. أعد فتح الملقّن للمحاولة مجددًا.", "Could not verify saved settings. Changes apply to this session only. Reopen the prompter to try again."],
    ["اختر النشرة أو الحلقة في نافذة برنامج ويندوز.", "Select a bulletin or episode in the Windows app."],
    ["تعذّر فتح نافذة مدار. استخدم «فتح من مدار» في برنامج ويندوز أو افتح نسخة محلية.", "Could not open Madar. Select Open from Madar in the Windows app or open a local copy."],
    ["انتقل التحكم إلى نافذة أخرى", "Control moved to another window"],
    ["تعذّر فتح النسخة من مدار. تحقّق من النص ثم أعد المحاولة.", "Could not open the Madar copy. Check the script and try again."],
    ["تعذّر تحديث الأخبار التالية. بقي النص كما هو.", "Could not refresh upcoming stories. The script is unchanged."],
    ["تغيّرت النسخة المفتوحة. لم تُحدّث الأخبار التالية.", "The open copy changed. Upcoming stories were not updated."],
    ["كنترول ويندوز", "Windows controller"],
    ["بانتظار التشغيل", "Waiting for Playout"],
    ["تحقّق من النشرة", "Check bulletin"],
    ["المتابعة معلّقة", "Follow on hold"],
    ["متابعة التشغيل", "Following Playout"],
    ["الفقرة غير متاحة", "Story unavailable"],
    ["جاهز للمتابعة", "Ready to follow"],
    ["أوقف متابعة الفقرات في ويندوز لاستخدام الانتقال التلقائي.", "Turn off Follow stories in Windows to use automatic advance."],
    ["عاد الاتصال. توقّفت القراءة لحماية موضعك. اضغط تشغيل للمتابعة.", "Reconnected. Scrolling paused to keep your place. Select Play to continue."],
    ["انقطع كنترول ويندوز", "Windows controller disconnected"],
    ["نُسخ معرّف الجلسة.", "Session ID copied."],
    ["انسخ المعرّف المحدد.", "Copy the selected ID."],
    ["اختر ملفًا أصغر من ٤ ميغابايت.", "Choose a file smaller than 4 MB."],
    ["اختر ملفًا أو امسح النص الملصق أولًا.", "Choose a file or clear the pasted text first."],
    ["يتجاوز النص نصف مليون حرف. قسّمه إلى أكثر من جلسة.", "The script exceeds 500,000 characters. Split it into shorter sessions."],
    ["اختر ملفًا أو الصق النص.", "Choose a file or paste text."],
    ["نص محلي", "Local script"],
    ["ملف التلقين غير صالح. تأكد من تصديره من مدار.", "Invalid prompter file. Check that it was exported from Madar."],
    ["أفلت ملف TXT أو JSON هنا أو الصق النص. لجلب نشرة مباشرة شغّل برنامج ويندوز أو افتح الملقّن داخل مدار.", "Drop a TXT or JSON file here or paste text. To load a bulletin directly, use the Windows app or open the prompter in Madar."],
    ["اللغة", "Language"],
    ["تعذّر حفظ اللغة. أعد المحاولة.", "Could not save the language. Try again."],
  ]);
  const languageKey = "madar.prompter.language.v1";
  let language = "ar", storeLanguage;
  const tr = value => language === "en" ? english.get(value) ?? value : value;
  const labels = [];
  for (const el of document.querySelectorAll("title,body *")) {
    for (const node of el.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE || !english.has(node.data.trim())) continue;
      const original = node.data;
      labels.push(() => { node.data = original.replace(original.trim(), tr(original.trim())); });
    }
    for (const attr of ["title", "aria-label"]) {
      const original = el.getAttribute(attr);
      if (english.has(original)) labels.push(() => el.setAttribute(attr, tr(original)));
    }
  }
  function setLanguage(next) {
    if ((next !== "en" && next !== "ar") || language === next) return;
    // Re-evaluate pending status messages without rebuilding open dialogs.
    const current = language === "ar" ? english : new Map([...english].map(([ar,en])=>[en,ar]));
    for (const id of ["notice","intro","pairNote","catalogNote","installStatus","fileMessage","connection","layoutStatus"]) {
      const message = $(id).textContent;
      if (current.has(message)) $(id).textContent = current.get(message);
    }
    language = next;
    document.documentElement.lang = next;
    document.documentElement.dir = next === "en" ? "ltr" : "rtl";
    for (const apply of labels) apply();
    $("language").value = next;
    renderLayouts();
    if (data) {
      for (const nav of [$("list"), $("mobileList")]) {
        for (const row of nav.children) row.querySelector("span").textContent = storyName(+row.dataset.num);
      }
    }
    controls();
    measure();
    if (!screenId) publishScreens();
  }
  $("language").onchange = () => {
    setLanguage($("language").value);
    if (portable) storeLanguage?.(language);
    else {
      try { localStorage.setItem(languageKey, language); }
      catch { notice(tr("تعذّر حفظ اللغة. أعد المحاولة.")); }
    }
  };
  const presets = {
    near: { size: 48, width: 84, lineGap: 155 },
    studio: { size: 76, width: 80, lineGap: 155 },
    far: { size: 116, width: 86, lineGap: 145 },
  };
  const defaults = {
    ...presets.studio, marker: 36, font: 0, ink: 0, guide: 0, bold: true,
    mirror: false, vertical: false, advance: false, manual: false, focus: false,
  };
  const settings = { ...defaults };
  const inputOf = (key) => $(key === "guide" ? "guideStyle" : key);
  const displayKey = "madar.prompter.display.v1";
  const displayDefaults = {...defaults, wpm:130};
  const unavailable = "تعذّر التحقق من الإعدادات المحفوظة. التغييرات لهذه الجلسة فقط. أعد فتح الملقّن للمحاولة مجددًا.";
  let storageState = "loading", storedDisplay = {}, lastWebValue = null;
  let layouts = [], confirmDelete = false;
  const layoutName = value => typeof value === "string" && value.length > 0 && value.length <= 36 &&
    value.trim() === value && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value);
  const snapshot = () => ({ ...settings, wpm });
  function validDisplay(value, complete = false) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    if (complete && Object.keys(value).length !== Object.keys(displayDefaults).length) return false;
    return Object.entries(value).every(([key, field]) => {
      if (!Object.hasOwn(displayDefaults, key)) return false;
      if (typeof displayDefaults[key] === "boolean") return typeof field === "boolean";
      const el = key === "wpm" ? $("speed") : inputOf(key);
      return Number.isInteger(field) && field >= Number(el.min || 0) && field <= Number(el.max || 2);
    });
  }
  function validLayouts(rows) {
    if (!Array.isArray(rows) || rows.length > 8) return false;
    const known = new Set();
    let startup = false;
    for (const row of rows) {
      if (!layoutName(row?.name) || known.has(row.name) || typeof row.startup !== "boolean" ||
          Object.keys(row).length !== 3 || !validDisplay(row.prefs,true) || (row.startup && startup)) return false;
      if (row.startup) startup = true;
      known.add(row.name);
    }
    return true;
  }
  function renderLayouts(selected = $("layoutList").selectedIndex) {
    const list = $("layoutList");
    list.replaceChildren();
    for (const row of layouts) {
      const option = new Option((row.startup ? "★ " : "") + row.name);
      option.dir = "auto";
      list.add(option);
    }
    if (!layouts.length) list.add(new Option(tr(storageState === "loading" ? "جارٍ تحميل التخطيطات…" : "لا توجد تخطيطات بعد")));
    list.selectedIndex = limit(selected,0,list.length-1);
    list.disabled = !layouts.length || storageState !== "ready";
    $("saveLayout").disabled = $("resetLayout").disabled = storageState !== "ready";
    if (storageState === "blocked") layoutStatus(unavailable);
    for (const key of ["applyLayout","defaultLayout","deleteLayout"]) $(key).disabled = list.disabled;
    $("defaultLayout").textContent = tr(layouts[list.selectedIndex]?.startup ? "إلغاء الافتراضي" : "تعيين افتراضي");
    $("deleteLayout").textContent = tr("حذف");
    confirmDelete = false;
  }
  function layoutStatus(message) { $("layoutStatus").textContent = tr(message); }
  function storageError() {
    layoutStatus("تعذّر الحفظ على هذا الجهاز. التغييرات لهذه الجلسة فقط.");
    notice($("layoutStatus").textContent);
  }
  function blockStorage() {
    storageState = "blocked";
    renderLayouts();
    notice(tr(unavailable));
  }
  let wpm = 130, storePortable = null;
  function restore(saved) {
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new Error("preferences");
    const {layouts:rows = [], ...values} = saved;
    if (!validDisplay(values) || !validLayouts(rows)) throw new Error("preferences");
    layouts = rows;
    const selected = layouts.findIndex(row=>row.startup);
    // A slow local GET must not change an active display. Keep the full library
    // and merge only the fields the operator actually touched during startup.
    const edited = Object.keys(storedDisplay).length > 0;
    if (!edited && !playing) {
      restoreDisplay(selected >= 0 ? layouts[selected].prefs : values);
      storedDisplay = snapshot();
    } else storedDisplay = {...displayDefaults, ...values, ...storedDisplay};
    storageState = "ready";
    renderLayouts(selected);
    if (edited) persistDisplay();
  }
  function restoreDisplay(saved) {
    for (const key of Object.keys(defaults)) {
      if (typeof defaults[key] === "boolean") {
        if (typeof saved[key] === "boolean") settings[key] = saved[key];
      } else if (Number.isInteger(saved[key])) {
        const input = inputOf(key);
        settings[key] = limit(saved[key], Number(input.min || 0), Number(input.max || 2));
      }
    }
    if (Number.isInteger(saved.wpm)) wpm = limit(saved.wpm, 60, 240);
  }
  function remember(changes = snapshot()) {
    Object.assign(storedDisplay,changes);
    if (storageState === "ready") persistDisplay();
  }
  function persistDisplay() {
    const prefs = {...storedDisplay, layouts};
    if (portable) storePortable?.(prefs);
    else if (!screenId) {
      try {
        // Do not clobber a newer library from another operator tab.
        if (localStorage.getItem(displayKey) !== lastWebValue) return blockStorage();
        const value = JSON.stringify(prefs);
        localStorage.setItem(displayKey,value);
        lastWebValue = value;
      } catch { blockStorage(); }
    }
  }
  // Only a successful bulletin import establishes a refresh source. It never travels in a script.
  let bulletinSource = null, refreshRequest = null;
  // The native app alone can enable Playout. The clock carries identifiers,
  // never copy, scroll positions, credentials or a request to unblank.
  let studioCopy, studioCursor, studioStatus, studioArmed = false;
  const studioAdvance = () => Boolean(studioCopy && studioStatus);
  const studioId = value => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
  function identifyCopy(raw, items, selection) {
    const ids = [raw.showId,raw.bulletinId,raw.id].filter(id => id !== undefined);
    if (!selection && (!studioId(ids[0]) || ids.some(id => id !== ids[0]))) return;
    const stories = new Map();
    for (const [i,row] of items.entries()) {
      if (!studioId(row.id) || stories.has(row.id)) return;
      stories.set(row.id,i);
    }
    return { showId:selection ? undefined : ids[0], selection, stories };
  }
  function releaseStudio() {
    studioArmed = false;
    studioCursor = null;
  }
  function followStudio(frame) {
    if (!frame || !studioCopy || remote || screenId || closing) {
      releaseStudio();
      return frame === undefined ? undefined : !frame ? "offline" : "script";
    }
    if (!Number.isSafeInteger(frame.link) || !/^[a-f0-9]{32}$/.test(frame.session) ||
        !/^\d{1,19}$/.test(frame.take) || !/^\d{1,19}$/.test(frame.sequence) ||
        !["idle","paused","held","playing"].includes(frame.state)) {
      releaseStudio();
      return "offline";
    }
    const prior = studioCursor;
    const same = prior && prior.link === frame.link && prior.session === frame.session;
    if (same && (BigInt(frame.take) < BigInt(prior.take) || BigInt(frame.sequence) < BigInt(prior.sequence))) {
      releaseStudio();
      return "offline";
    }
    // Consume every take, even those ignored while paused or in another
    // bulletin. A reconnect, new session or user action always re-baselines.
    studioCursor = frame;
    const matches = studioCopy.selection ? frame.selection === studioCopy.selection : frame.showId === studioCopy.showId;
    if (!matches && !(frame.state === "idle" && frame.showId === "")) {
      studioArmed = false;
      return "script";
    }
    if (!same) studioArmed = false;
    if (blank || settings.manual) studioArmed = false;
    else if (playing) studioArmed = true;
    if (!studioArmed) return "manual";
    if (frame.state !== "playing") return "waiting";
    const dest = studioCopy.stories.get(frame.storyId);
    if (dest === undefined || !narration(data.items[dest].text)) return "story";
    if (same && BigInt(frame.sequence) > BigInt(prior.sequence) && BigInt(frame.take) > BigInt(prior.take)) {
      command("select",dest);
      command("play");
      studioCursor = frame;
      studioArmed = playing;
    }
    return "ready";
  }
  let data = null,
    count = 0,
    lines = [],
    word = 0,
    index = 0,
    playing = false,
    blank = false;
  let tick = clock(),
    prevSecond = -1,
    version = 0,
    remote = null,
    closing = false,
    alertTimer;
  const screens = new Map(),
    screenPorts = new Map();
  const state = () => ({ index, word, wpm, playing, blank });
  const follower = () => Boolean(screenId || remote?.role === "reader");
  // Local presenter privileges never travel in the preferences file, script or remote session.
  let presenterPort, presenterAllowed = false, lastFrame = 0, scriptNumber = 0;
  // Note visibility is a local, per-script decision. Never add it to a saved
  // layout or the synchronized playback state.
  let dismissed = false, glassCue = null;
  function narration(text) {
    if (!text.includes("[")) return text.trim();
    let result = "", depth = 0;
    for (const ch of text) {
      if (ch === "[") { if (!depth++) result += " "; }
      else if (ch === "]" && depth) depth--;
      else if (!depth) result += ch;
    }
    return result.trim();
  }
  const cueText = note => typeof note === "string" && note.length <= 300 &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]|<[^>]*>/.test(note)
    ? narration(note).replace(/\s+/g," ") : "";
  const spokenItems = () => data.items.map(({id,title,text})=>({id,title,text}));
  function currentCue(forDisplay) {
    if (!data || blank || dismissed) return null;
    const mode = $("noteMode").value;
    if (mode === "off" || (forDisplay && mode === "control")) return null;
    const text = data.items[index].presenterNote;
    return text ? {index, mode:forDisplay ? mode : "control", text} : null;
  }
  function renderCue() {
    const cue = screenId ? glassCue : currentCue(document.fullscreenElement === $("stage"));
    const text = !blank && cue?.index === index ? cue.text : "";
    const inline = text && cue.mode === "inline";
    const bar = $("noteBar"), lead = $("inlineCue");
    const setText = (el,value) => { if (el.textContent !== value) el.textContent = value; };
    setText($("noteText"), inline ? "" : text);
    setText(lead.querySelector("span"), inline ? text : "");
    bar.toggleAttribute("data-display",cue?.mode === "cue");
    bar.hidden = !text || !!inline;
    lead.hidden = !inline;
    if (inline) lead.style.transform = $("paper").style.transform;
  }
  function notice(text) {
    clearTimeout(alertTimer);
    $("notice").textContent = text;
    $("notice").hidden = false;
    alertTimer = setTimeout(() => {
      $("notice").hidden = true;
    }, 7000);
  }
  function validate(raw) {
    const error = () => {
      throw new Error(tr("اختر ملف ملقّن مدار الصحيح. الحد ٥٠٠ فقرة ونصف مليون حرف."));
    };
    const str = (v, max, empty = false) => {
      if (typeof v !== "string" || v.length > max || (!empty && !v.trim())) error();
      return v;
    };
    if (
      raw?.version !== 1 ||
      !Array.isArray(raw.items) ||
      !raw.items.length ||
      raw.items.length > 500 ||
      !Number.isInteger(raw.active) ||
      raw.active < 0 ||
      raw.active >= raw.items.length
    )
      error();
    let total = 0;
    const items = raw.items.map((r) => {
      const text = str(r?.text, 40000, true);
      total += text.length;
      const item = { id: str(r.id, 256), title: str(r.title, 300, true), text };
      const note = cueText(r.presenterNote);
      if (note) item.presenterNote = note;
      return item;
    });
    if (total > 500000) error();
    return { version: 1, title: str(raw.title, 300, true), active: raw.active, items };
  }
  function fromText(text, title) {
    const parts = text
      .trim()
      .split(/\r?\n[ \t]*\r?\n+/)
      .filter((v) => v.trim());
    return validate({
      version: 1,
      title,
      active: 0,
      items: parts.map((text, i) => ({
        id: "line-" + i,
        title: narration(text).slice(0, 52).replace(/\s+/g, " "),
        text,
      })),
    });
  }
  function storyName(i) {
    return data?.items[i]?.title || tr("فقرة ") + (i + 1);
  }
  function readout() {
    const seconds = Math.ceil((Math.max(0, count - word) * 60) / wpm);
    if (seconds !== prevSecond) {
      $("left").textContent = [Math.floor(seconds / 60), seconds % 60]
        .map((n) => String(n).padStart(2, "0"))
        .join(":");
      prevSecond = seconds;
    }
    const progress = count ? Math.round((word / count) * 1000) : 0;
    if (
      $("percent").textContent !== Math.round(progress / 10) + "%" ||
      $("seek").value !== String(progress)
    ) {
      $("percent").textContent = Math.round(progress / 10) + "%";
      $("seek").value = String(progress);
    }
  }
  function activeLine(layout = lines) {
    let l = 0,
      r = layout.length - 1;
    while (l < r) {
      const mid = Math.ceil((l + r) / 2);
      if (layout[mid].start <= word) l = mid;
      else r = mid - 1;
    }
    return l;
  }
  function draw() {
    if (!lines.length) return;
    const l = activeLine(), here = lines[l],
      next = lines[l + 1];
    // Scroll continuously to the next baseline as the current line is read.
    const delta = next ? (next.y - here.y) * limit((word - here.start) / (next.start - here.start), 0, 1) : 0;
    $("paper").style.transform = "translate3d(0," + (-(here.y + delta)).toFixed(2) + "px,0)";
    if (!$("inlineCue").hidden) $("inlineCue").style.transform = $("paper").style.transform;
  }
  function measure() {
    const paper = $("paper");
    const stage = $("reading");
    const columnWidth = (stage.clientWidth * settings.width) / 100;
    const byHeight = stage.clientHeight / (2.5 * settings.lineGap / 100);
    const maximum = Math.max(24, Math.floor(Math.min(columnWidth / 6.8, byHeight)));
    const size = Math.min(settings.size, maximum);
    paper.style.fontSize = size + "px";
    $("guide").style.setProperty("--row-height", size * settings.lineGap / 100 + "px");
    $("quickSize").textContent = size;
    $("quickSize").title = tr("حجم الخط في هذه المعاينة ") + size + tr(" بكسل");
    $("fitNote").hidden = size === settings.size;
    $("fitNote").textContent = tr("المعاينة هنا ") + size + tr(" بكسل. تتكيّف كل شاشة مع مساحتها حتى الحجم المطلوب.");
    lines = [];
    for (const span of paper.children) {
      const fragments = span.getClientRects();
      if (fragments.length <= 1) {
        const y = span.offsetTop + span.offsetHeight / 2;
        if (!lines.length || Math.abs(y - lines[lines.length - 1].y) > 2)
          lines.push({ start: +span.dataset.word, y });
      } else {
        // A long word can wrap, and bidirectional runs can share a baseline.
        const flip = screenId && settings.vertical;
        const box = paper.getBoundingClientRect();
        let part = 0;
        for (const rect of fragments) {
          const mid = (rect.top + rect.bottom) / 2;
          const y = flip ? box.bottom - mid : mid - box.top;
          if (!lines.length || Math.abs(y - lines[lines.length - 1].y) > 2)
            lines.push({ start: +span.dataset.word + part / fragments.length, y });
          part++;
        }
      }
    }
    $("inlineCue").style.setProperty("--first-baseline", (lines[0]?.y || 0) + "px");
    draw();
  }
  function view() {
    document.body.classList.toggle("focus", !screenId && settings.focus);
    const root = document.documentElement.style;
    root.setProperty("--guide", settings.marker + "%");
    root.setProperty("--screen-guide", (settings.vertical ? 100 - settings.marker : settings.marker) + "%");
    root.setProperty("--margin", (100 - settings.width) / 2 + "%");
    root.setProperty("--flip-x", settings.mirror ? "-1" : "1");
    root.setProperty("--flip-y", settings.vertical ? "-1" : "1");
    $("px").textContent = settings.size + " px";
    $("mark").textContent = settings.marker + "%";
    $("column").textContent = settings.width + "%";
    $("spacing").textContent = settings.lineGap + "%";
    $("guide").dataset.style = settings.guide;
    $("paper").dataset.font = settings.font;
    $("paper").style.color = ["#fff","#ffefd2","#ffe16a"][settings.ink];
    $("paper").style.lineHeight = settings.lineGap / 100;
    $("paper").style.fontWeight = settings.bold ? "700" : "400";
    $("fontUp").disabled = settings.size >= 180;
    $("fontDown").disabled = settings.size <= 24;
    for (const button of document.querySelectorAll("[data-distance]")) {
      const match = Object.entries(presets[button.dataset.distance]).every(([k,v]) => settings[k] === v);
      button.setAttribute("aria-pressed",String(match));
    }
    for (const name of Object.keys(settings)) {
      if (name !== "manual") inputOf(name)[typeof settings[name] === "boolean" ? "checked" : "value"] = settings[name];
    }
    measure();
  }
  function controls() {
    const locked = follower() || !data;
    const manual = settings.manual && !follower();
    document.body.classList.toggle("manual",manual);
    $("motion").textContent = manual ? tr("يدوي") : tr("آلي");
    $("motion").setAttribute("aria-pressed", String(manual));
    $("motion").disabled = follower();
    $("presenterControl").disabled = follower();
    $("title").textContent = data ? storyName(index) : "";
    $("upcoming").textContent = data?.items[index + 1] ? tr("التالي · ") + storyName(index + 1) : "";
    $("program").textContent = data?.title || tr("جلسة محلية");
    $("count").textContent = data?.items.length || "";
    $("mode").textContent = blank
      ? tr("محجوب")
      : playing
        ? tr("يقرأ الآن")
        : count && word >= count
          ? tr("انتهت الفقرة")
          : tr("متوقف");
    $("mode").classList.toggle("run", playing);
    $("toggle").classList.toggle("run", playing);
    icon($("toggle"), manual ? "lineDown" : playing ? "pause" : "play", manual ? tr("سطر تالٍ") : playing ? tr("إيقاف") : tr("تشغيل"));
    icon($("down"), manual ? "lineUp" : "minus", "");
    icon($("up"), manual ? "lineDown" : "plus", "");
    $("down").setAttribute("aria-label", manual ? tr("السطر السابق") : tr("إبطاء"));
    $("up").setAttribute("aria-label", manual ? tr("السطر التالي") : tr("تسريع"));
    $("blank").setAttribute("aria-pressed", String(blank));
    icon($("blank"), blank ? "monitor" : "eye", blank ? tr("إظهار النص") : tr("حجب الشاشة"));
    document.body.classList.toggle("black", blank);
    renderCue();
    $("rate").textContent = manual ? tr("سطر بسطر") : wpm + tr(" كلمة/د");
    $("speed").value = wpm;
    $("empty").hidden = !!data;
    $("prev").disabled = locked || !index;
    $("next").disabled = locked || index >= data.items.length - 1;
    for (const key of ["restart", "up", "down", "speed", "blank", "advance"]) $(key).disabled = locked;
    $("advance").disabled = locked || manual || studioAdvance();
    $("advance").parentElement.title = studioAdvance() ? tr("أوقف متابعة الفقرات في ويندوز لاستخدام الانتقال التلقائي.") : "";
    for (const key of ["toggle", "seek"]) $(key).disabled = locked || !count || blank;
    $("open").disabled = follower();
    $("chooseMadar").hidden = !data || fileMode;
    $("chooseMadar").disabled = follower();
    $("refreshNext").hidden = !bulletinSource?.query;
    $("refreshNext").disabled = !!remote || !!refreshRequest;
    $("refreshNext").title = remote ? tr("افصل مزامنة الجهازين قبل التحديث") : tr("تحديث الأخبار التالية دون تغيير الفقرة الحالية");
    $("display").disabled = !data;
    $("save").disabled = !data;
    for (const el of document.querySelectorAll("nav button")) {
      el.disabled = locked;
      el.setAttribute("aria-current", String(+el.dataset.num === index));
    }
    readout();
    draw();
  }
  function setStory(i) {
    index = limit(i, 0, data.items.length - 1);
    dismissed = false;
    $("noteBar").scrollTop = 0;
    word = 0;
    prevSecond = -1;
    const plain = narration(data.items[index].text);
    let parts = plain.match(/\S+\s*/gu) || [];
    count = parts.length;
    const content = document.createDocumentFragment();
    if (!count) parts = ["—"];
    for (let n = 0; n < parts.length; n++) {
      const span = document.createElement("span");
      span.dataset.word = n;
      span.textContent = parts[n].trimEnd();
      content.append(span, document.createTextNode(parts[n].slice(span.textContent.length)));
    }
    $("paper").replaceChildren(content);
    measure();
    controls();
    $("list").children[index]?.scrollIntoView({ block: "nearest" });
  }
  function buildLists() {
    for (const nav of [$("list"), $("mobileList")]) {
      nav.replaceChildren();
      data.items.forEach((row, n) => {
        const button = document.createElement("button"),
          seq = document.createElement("i"),
          name = document.createElement("span");
        name.dir = "auto";
        name.textContent = storyName(n);
        seq.textContent = String(n + 1).padStart(2, "0");
        button.append(seq, name);
        button.dataset.num = n;
        button.onclick = () => {
          $("chapters").close();
          command("select", n);
        };
        nav.append(button);
      });
    }
  }
  function load(raw, local = true, source = null) {
    const script = validate(raw);
    releaseStudio();
    studioCopy = portable && local && !screenId ? identifyCopy(source || raw,script.items,source?.selection) : undefined;
    refreshRequest?.abort();
    refreshRequest = null;
    bulletinSource = source;
    if (local) {
      scriptNumber++;
      $("noteMode").value = "control";
      $("presenterControl").checked = false;
      $("presenterHelp").hidden = true;
    }
    if (local && remote) disconnect();
    data = script;
    playing = false;
    // Loading another script must not unblank a glass the operator has hidden.
    buildLists();
    setStory(script.active);
    if (local) {
      for (const [key, w] of screens) sendScreen(key, w, true);
      update();
    }
  }
  function refreshUpcoming(raw) {
    if (!data || !bulletinSource || remote || screenId || closing) return;
    const fresh = validate(raw);
    // The reader may have advanced while the request was in flight. Pin the prefix at application time.
    advanceClock();
    const prefix = data.items.slice(0, index + 1);
    if (prefix.some((row, n) => row.id !== fresh.items[n]?.id) ||
        new Set(fresh.items.map(row => row.id)).size !== fresh.items.length) {
      notice(tr("تغيّر ترتيب الفقرات حتى موضع القراءة. بقي النص كما هو. افتح النشرة مجددًا لمراجعة الترتيب."));
      return;
    }
    const tail = fresh.items.slice(index + 1);
    if (data.items.length === fresh.items.length && tail.every((row, n) => {
      const old = data.items[index + 1 + n];
      return old.id === row.id && old.title === row.title && old.text === row.text &&
        old.presenterNote === row.presenterNote;
    })) {
      notice(tr("لا تغييرات في الأخبار التالية."));
      return;
    }
    // Recheck the combined copy against the normal limits. Never rebuild the running paper or reset the clock.
    data = validate({ ...data, active: index, items: [...prefix, ...tail] });
    if (portable) studioCopy = identifyCopy(bulletinSource,data.items,bulletinSource.selection);
    scriptNumber++;
    buildLists();
    controls();
    $("list").children[index]?.scrollIntoView({ block: "nearest" });
    for (const [key, win] of screens) sendScreen(key, win, true);
    notice(tr("حُدّثت الأخبار التالية. بقيت الفقرة الحالية كما هي."));
  }
  function update() {
    tick = clock();
    version++;
    controls();
    if (!screenId) publishScreens();
    if (remote?.role === "host") sendPosition();
  }
  function resizeText(step) {
    if (screenId) return;
    const from = step < 0 && !screens.size ? Number($("quickSize").textContent) || settings.size : settings.size;
    settings.size = limit(Math.ceil(from / 2) * 2 + step,24,180);
    remember({size:settings.size});
    view();
    publishScreens();
  }
  function setMotion(manual) {
    if (follower() || settings.manual === manual) return;
    releaseStudio();
    settings.manual = manual;
    playing = false;
    remember({manual});
    update();
  }
  function linePosition(delta, layout = lines) {
    const pos = activeLine(layout) + delta;
    return pos < 0 ? 0 : layout[pos]?.start ?? count;
  }
  function motionCommand(action) {
    if (action === "primary") return settings.manual ? "lineDown" : playing ? "pause" : "play";
    if (action === "primaryRepeat") return settings.manual ? "lineDown" : null;
    if (action === "keyUp") return settings.manual ? "lineUp" : "faster";
    if (action === "keyDown") return settings.manual ? "lineDown" : "slower";
    return action;
  }
  function trigger(action, value) {
    if (!screenId) {
      const resolved = motionCommand(action);
      if (resolved) command(resolved,value);
      return;
    }
    if (!presenterAllowed || blank || !data || clock() - lastFrame > 3600) return;
    if (["lineDown","lineUp","keyDown","keyUp","primary","primaryRepeat"].includes(action)) {
      // The display owns wrapping, but its last frame may be one or more
      // keystrokes behind. Only the controller knows the current position.
      value = lines.map(({ start }) => ({ start }));
    }
    presenterPort?.postMessage({action,value,index,scriptNumber});
  }
  function primaryAction() {
    trigger("primary");
  }
  function command(action, value) {
    if (action === "manual" || action === "auto") return setMotion(action === "manual");
    if (action === "fontUp" || action === "fontDown") return resizeText(action === "fontUp" ? 4 : -4);
    if (!data || follower()) return;
    if (!["speed","faster","slower"].includes(action)) releaseStudio();
    if (action === "lineUp" || action === "lineDown") {
      if (blank) return;
      value = linePosition(action === "lineUp" ? -1 : 1);
      action = "seek";
    }
    if (action === "select" || action === "prev" || action === "next") {
      const dest = action === "select" ? value : index + (action === "next" ? 1 : -1);
      if (dest < 0 || dest >= data.items.length) return;
      playing = false;
      setStory(dest);
    } else if (action === "play") {
      if (!count || blank || settings.manual) return;
      if (word >= count) word = 0;
      playing = true;
    } else if (action === "pause") playing = false;
    else if (action === "black") {
      playing = false;
      blank = true;
    } else if (action === "show") blank = false;
    else if (action === "restart") {
      playing = false;
      word = 0;
    } else if (action === "seek") {
      playing = false;
      word = limit(value, 0, count);
    } else if (["faster", "slower", "speed"].includes(action)) {
      wpm = limit(action === "speed" ? value : wpm + (action === "faster" ? 5 : -5), 60, 240);
      remember({wpm});
    } else return;
    update();
  }
  function advanceClock() {
    const now = clock();
    if (playing) {
      const progressed = word + (Math.max(0, now - tick) * wpm) / 60000;
      word = Math.min(count, progressed);
      if (word >= count) {
        if (!follower() && !studioAdvance() && settings.advance && index + 1 < data.items.length) {
          const carry = Math.min(progressed - count, wpm / 60);
          setStory(index + 1);
          word = Math.min(count, carry);
          playing = count > 0;
        } else playing = false;
        update();
      }
      draw();
      if (!screenId) readout();
    }
    tick = now;
  }
  function frame() {
    advanceClock();
    requestAnimationFrame(frame);
  }
  async function full() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await (screenId ? document.documentElement : $("stage")).requestFullscreen();
    } catch {
      notice(tr("تعذّر فتح ملء الشاشة في هذا المتصفح."));
    }
  }
  document.addEventListener("fullscreenchange", () => {
    renderCue();
    measure();
  });
  window.addEventListener("keydown", event => {
    if ((event.key.toLowerCase() !== "f" && event.code !== "KeyF") || event.ctrlKey || event.altKey || event.metaKey ||
        event.repeat || event.isComposing || event.target.matches("input,textarea,select") ||
        document.querySelector("dialog[open]")) return;
    event.preventDefault();
    full();
  });
  function apply(s, age = 0) {
    if (!data || !Number.isInteger(s.index) || !data.items[s.index]) return;
    const different = index !== s.index || s.playing !== playing || s.blank !== blank || s.wpm !== wpm;
    if (index !== s.index) setStory(s.index);
    playing = s.playing;
    blank = s.blank;
    wpm = s.wpm;
    const next = limit(s.word + (playing ? (age * wpm) / 60000 : 0), 0, count);
    if (!playing || different || Math.abs(word - next) > 0.12) word = next;
    tick = clock();
    if (different) controls();
    else {
      draw();
      readout();
    }
    if (!screenId) publishScreens();
  }
  function sendScreen(id, win, init = false) {
    if (win.closed) {
      screenPorts.get(id)?.close();
      screenPorts.delete(id);
      screens.delete(id);
      return;
    }
    // A transferred channel belongs to this document, even if the popup navigates.
    screenPorts.get(id)?.postMessage({
      type: "prompt:frame", id, settings, language, state: state(), scriptNumber,
      canControl: $("presenterControl").checked && !follower(),
      cue: currentCue(true),
      script: init && data ? {...data, items:spokenItems()} : undefined
    });
  }
  function publishScreens() {
    for (const [id, w] of screens) sendScreen(id, w);
    if (!remote && !screenId && !portable && !$("connection").classList.contains("warn")) {
      $("connection").textContent = screens.size ? tr("شاشات العرض · ") + screens.size : "";
    }
  }
  if (screenId) {
    document.body.classList.add("presenter", "black");
    const channel = new MessageChannel();
    presenterPort = channel.port1;
    channel.port1.onmessage = (e) => {
      if (e.data?.type !== "prompt:frame" || e.data.id !== screenId) return;
      setLanguage(e.data.language);
      if (e.data.script) load(e.data.script, false);
      if (!data) return;
      lastFrame = clock();
      scriptNumber = e.data.scriptNumber;
      glassCue = e.data.cue;
      presenterAllowed = e.data.canControl === true;
      document.body.classList.toggle("canDrive",presenterAllowed);
      const opts = e.data.settings;
      if (Object.keys(settings).some((k) => settings[k] !== opts[k])) {
        Object.assign(settings, opts);
        view();
      }
      apply(e.data.state);
      renderCue();
    };
    opener?.postMessage({ type: "prompt:ready", id: screenId }, target, [channel.port2]);
    setInterval(() => {
      if (!opener || opener.closed || clock() - lastFrame > 3600) {
        playing = false;
        presenterAllowed = false;
        glassCue = null;
        renderCue();
        if (!opener || opener.closed) document.body.classList.add("black");
      }
    }, 500);
    $("stage").ondblclick = full;
  } else {
    window.addEventListener("message", (e) => {
      if (
        !sameOrigin(e) ||
        e.data?.type !== "prompt:ready" ||
        !e.source ||
        screens.get(e.data.id) !== e.source ||
        !e.ports[0]
      )
        return;
      screenPorts.get(e.data.id)?.close();
      const {id}=e.data, port=e.ports[0];
      screenPorts.set(id,port);
      port.onmessage=({data:msg})=>{
        if (screenPorts.get(id)!==port || !screens.has(id) || screens.get(id).closed ||
            follower() || !data || !$("presenterControl").checked || blank ||
            msg?.scriptNumber!==scriptNumber || msg.index!==index) return;
        const action=motionCommand(msg.action), value=msg.value;
        if (action==="lineUp" || action==="lineDown") {
          if (!Array.isArray(value) || !value.length || value.length>40000 || value[0]?.start!==0 ||
              !value.every((row,i) => Number.isFinite(row?.start) && row.start<count &&
                (i===0 || row.start>value[i-1].start))) return;
          command("seek",linePosition(action==="lineUp" ? -1 : 1, value));
          return;
        }
        if (action==="seek" && Number.isFinite(value)) command("seek",value);
        if (["play","pause","prev","next","restart","faster","slower"].includes(action)) command(action);
      };
      sendScreen(e.data.id, e.source, true);
    });
    $("display").onclick = () => {
      if (screens.size >= 8) {
        notice(tr("يمكن فتح ثماني شاشات مذيع. أغلق شاشة قبل فتح أخرى."));
        return;
      }
      const id = screenKey(),
        url = new URL(location.href);
      url.search = "";
      url.hash = "screen=" + id;
      const win = window.open(url.href, "_blank", "popup,width=1280,height=720");
      if (!win) {
        notice(tr("اسمح بالنوافذ المنبثقة لفتح شاشة المذيع."));
        return;
      }
      screens.set(id, win);
    };
    setInterval(() => {
      if (playing && (document.hidden || clock() - tick > 100)) advanceClock();
      publishScreens();
    }, 650);
    const nonce = sid("load");
    if (nonce && opener && !fileMode) {
      const receive = (e) => {
        if (
          e.source !== opener ||
          e.origin !== location.origin ||
          e.data?.type !== "madar:prompter:load" ||
          e.data.nonce !== nonce
        )
          return;
        window.removeEventListener("message", receive);
        try {
          load(e.data.script);
        } catch (err) {
          notice(err.message);
        }
        history.replaceState(null, "", location.pathname + location.search);
        window.opener = null;
      };
      window.addEventListener("message", receive);
      opener.postMessage({ type: "madar:prompter:ready", nonce }, target);
    }
  }

  const sessions = "/api/v1/prompter/sessions";
  const csrf = { "X-NRCS-Client": "web", "Content-Type": "application/json" };
  const canPair = !portable && location.protocol !== "file:" && Boolean(crypto.subtle);
  function netLabel(text, warn = false) {
    $("connection").classList.toggle("warn", warn);
    $("connection").textContent = text;
    $("pairNote").textContent = text;
  }
  function syncUI() {
    $("host").disabled = $("join").disabled = !data || !!remote;
    $("room").readOnly = !!remote;
    $("leave").disabled = !remote;
    $("copyRoom").disabled = !$("room").value;
    $("webPair").hidden = !canPair;
    if (!canPair)
      $("pairNote").textContent =
        tr("الربط بين الأجهزة متاح من نسخة الويب في مدار عبر اتصال آمن. يعمل البرنامج المحمول على شاشات هذا الكمبيوتر.");
    else if (!data) $("pairNote").textContent = tr("افتح نصًا أولًا لربط الأجهزة.");
  }
  function disconnect(message = "") {
    const old = remote;
    if (!old) return;
    remote = null;
    clearInterval(old.timer);
    clearTimeout(old.followUp);
    old.abort?.abort();
    if (old.role === "host" && old.id) {
      fetch(sessions + "/" + old.id, {
        method: "DELETE",
        headers: { "X-NRCS-Client": "web" },
        keepalive: true,
      }).catch(() => {});
    }
    if (closing) return;
    playing = false;
    netLabel(message, !!message);
    if (message) notice(message);
    $("room").value = "";
    syncUI();
    update();
  }
  function fault(error, session) {
    if (remote !== session) return;
    if (error.status === 401 || error.status === 403)
      return disconnect(tr("تحقق من دخولك وصلاحية الملقّن في هذه المحطة."));
    if ([404, 409, 400].includes(error.status))
      return disconnect(tr("انتهت الجلسة أو اختلفت نسخة النص. افتح النص المطابق ثم أعد الربط."));
    if (clock() - session.last > 12000) return disconnect(tr("توقفت المزامنة. أعد الربط عند عودة الاتصال."));
    netLabel(tr("تعذّر الاتصال"), true);
    if (session.role === "reader" && playing) {
      playing = false;
      update();
    }
  }
  async function exchange(session, method, body) {
    const controller = (session.abort = new AbortController());
    const timer = setTimeout(() => controller.abort(), 2300);
    try {
      const resp = await fetch(sessions + (session.id ? "/" + session.id : ""), {
        method,
        signal: controller.signal,
        cache: "no-store",
        redirect: "error",
        headers: method === "GET" ? { "X-Prompter-Digest": session.digest } : csrf,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!resp.ok) throw Object.assign(new Error("sync"), { status: resp.status });
      return resp.status === 204 ? null : await resp.json();
    } finally {
      clearTimeout(timer);
    }
  }
  async function sendPosition() {
    const s = remote;
    if (!s || s.role !== "host" || !s.id || s.inFlight) return;
    clearTimeout(s.followUp);
    const remaining = 180 - (clock() - (s.sentAt || 0));
    if (remaining > 0) {
      s.followUp = setTimeout(sendPosition, remaining);
      return;
    }
    s.sentAt = clock();
    s.inFlight = true;
    const sent = version;
    try {
      await exchange(s, "PUT", { digest: s.digest, state: { ...state(), seq: ++s.seq } });
      s.last = clock();
      if (remote === s) netLabel(tr("مشاركة الموضع"));
    } catch (err) {
      fault(err, s);
    } finally {
      s.inFlight = false;
      if (remote === s && sent !== version) s.followUp = setTimeout(sendPosition, 100);
    }
  }
  async function pollPosition() {
    const s = remote;
    if (!s || s.role !== "reader" || s.inFlight) return;
    s.inFlight = true;
    try {
      const out = await exchange(s, "GET");
      if (remote !== s) return;
      if (!out?.state || !Number.isFinite(out.ageMs) || out.ageMs > 3200) throw new Error("stale");
      if (out.state.seq >= s.seq) {
        s.last = clock();
        s.seq = out.state.seq;
        netLabel(tr("متصل بالكنترول"));
        apply(out.state, out.ageMs);
        if (!s.received) {
          s.received = true;
          $("sync").close();
        }
      }
    } catch (err) {
      fault(err, s);
    } finally {
      s.inFlight = false;
    }
  }
  async function pair(role) {
    if (!data || remote || !canPair) return;
    const id = role === "host" ? "" : $("room").value.trim();
    if (role === "reader" && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) {
      $("pairNote").textContent = tr("الصق معرّف الجلسة من شاشة الكنترول.");
      return;
    }
    playing = false;
    clearTimeout(alertTimer);
    $("notice").hidden = true;
    const s = (remote = { role, id, seq: 0, last: clock() });
    netLabel(tr("جارٍ الربط…"));
    controls();
    syncUI();
    try {
      const bytes = new TextEncoder().encode(JSON.stringify(spokenItems()));
      const result = await crypto.subtle.digest("SHA-256", bytes);
      if (remote !== s) return;
      s.digest = Array.from(new Uint8Array(result), (v) => v.toString(16).padStart(2, "0")).join("");
      if (role === "host") {
        const room = await exchange(s, "POST", { digest: s.digest, state: { ...state(), seq: 0 } });
        if (remote !== s) return;
        if (!room?.id) throw new Error("session");
        s.id = room.id;
        $("room").value = s.id;
        netLabel(tr("مشاركة الموضع"));
        s.timer = setInterval(sendPosition, 1000);
        syncUI();
      } else {
        s.timer = setInterval(pollPosition, 950);
        await pollPosition();
      }
    } catch (err) {
      fault(err, s);
      if (remote === s) disconnect(tr("لم يبدأ الربط. راجع اتصالك بمدار."));
    }
  }
  // Only hosted control pages advertise this app. The portable host and the presenter glass share the HTML.
  function webInstall(requested) {
    const open = $("installOpen"), guide = $("installGuide"), install = $("installNow"), status = $("installStatus");
    let pending = null;
    let installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    open.hidden = installed;
    open.onclick = () => guide.showModal();
    window.addEventListener("beforeinstallprompt", event => {
      if (installed) return;
      event.preventDefault();
      pending = event;
      install.hidden = false;
      status.textContent = tr("ثبّت ملقّن مدار لفتحه مباشرة من جهازك.");
    });
    window.addEventListener("appinstalled", () => {
      installed = true;
      pending = null;
      open.hidden = install.hidden = $("installSteps").hidden = true;
      status.textContent = tr("تم تثبيت ملقّن مدار.");
    });
    install.onclick = async () => {
      const prompt = pending;
      if (!prompt || installed) return;
      pending = null;
      install.hidden = true;
      try {
        await prompt.prompt();
        const { outcome } = await prompt.userChoice;
        if (!installed) status.textContent = outcome === "accepted"
          ? tr("وافق المتصفح على الطلب. انتظر اكتمال التثبيت على جهازك.")
          : tr("لم يكتمل التثبيت. يمكنك الاستمرار من المتصفح.");
      } catch {
        if (!installed) status.textContent = tr("تعذّر فتح نافذة التثبيت. جرّب قائمة المتصفح.");
      }
    };
    for (const [rel, href] of [["manifest", "./manifest.webmanifest"], ["apple-touch-icon", "./icon-192.png"]]) {
      const link = document.createElement("link");
      link.rel = rel;
      link.href = href;
      document.head.append(link);
    }
    if (requested) {
      if (installed) {
        status.textContent = tr("الملقّن مفتوح بالفعل في نافذة تطبيق مستقلة.");
        $("installSteps").hidden = true;
      }
      guide.showModal();
    }
  }
  // Hosted reads use the signed-in browser session. The portable window
  // handles its own login and passes only the selected copy to the page.
  function catalog() {
    const form = $("catalogForm"),
      panel = $("catalog"),
      list = $("shows"),
      note = $("catalogNote");
    let current = null;
    $("refreshNext").onclick = async () => {
      const source = bulletinSource;
      if (!source?.query || refreshRequest || remote || follower()) return;
      const request = new AbortController();
      refreshRequest = request;
      $("refreshNext").disabled = true;
      const timeout = setTimeout(() => request.abort(), 15000);
      try {
        const response = await fetch("/api/v1/prompter/script?" + source.query, {
          signal: request.signal, cache: "no-store", redirect: "error", credentials: "same-origin",
        });
        if (!response.ok) throw Object.assign(new Error("refresh"), { status: response.status });
        const raw = await response.json();
        if (bulletinSource === source && refreshRequest === request && !request.signal.aborted) refreshUpcoming(raw);
      } catch (err) {
        if (bulletinSource !== source || refreshRequest !== request || closing || remote) return;
        notice(({
          401: tr("سجّل الدخول إلى مدار ثم أعد التحديث."),
          403: tr("لا تتوفر صلاحية قراءة هذه النشرة."),
          404: tr("النشرة أو النص المعتمد غير متاح."),
          429: tr("طلبات كثيرة. انتظر قليلًا ثم أعد التحديث."),
        }[err.status] || tr("تعذّر تحديث الأخبار التالية.")) + tr(" بقي النص كما هو."));
      } finally {
        clearTimeout(timeout);
        if (refreshRequest === request) {
          refreshRequest = null;
          $("refreshNext").disabled = !!remote;
        }
      }
    };
    const reset = () => {
      current?.abort();
      current = null;
      $("login").hidden = true;
      $("find").disabled = false;
      list.replaceChildren();
      list.disabled = $("receive").disabled = true;
      note.textContent = tr("اضغط تحديث لعرض القائمة.");
    };
    const query = async (script) => {
      if (!panel.open || follower() || (script && !list.value)) return;
      if (!form.reportValidity()) return;
      if (!script) reset();
      const request = new AbortController();
      current?.abort();
      current = request;
      const timeout = setTimeout(() => request.abort(), 15000);
      const params = new URLSearchParams({ date: $("date").value, kind: $("kind").value });
      if (script) params.set("id", list.value);
      list.disabled = $("find").disabled = $("receive").disabled = true;
      $("login").hidden = true;
      note.textContent = script ? tr("جارٍ جلب النص…") : tr("جارٍ جلب القائمة…");
      try {
        const response = await fetch("/api/v1/prompter/" + (script ? "script?" : "catalog?") + params, {
          signal: request.signal,
          cache: "no-store",
          redirect: "error",
          credentials: "same-origin",
        });
        if (!response.ok) throw Object.assign(new Error("catalog"), { status: response.status });
        const value = await response.json();
        if (current !== request || !panel.open || follower()) return;
        if (script) {
          load(value, true, params.get("kind") === "bulletin" ? { query: params.toString() } : null);
          panel.close();
          return;
        }
        if (!Array.isArray(value.items)) throw new Error("bad catalog");
        for (const item of value.items) {
          const title = [item.time, item.title].filter(Boolean).join(" · ");
          const option = new Option(title, item.id);
          option.title = title;
          option.dir = "auto";
          list.add(option);
        }
        if (list.length) list.selectedIndex = 0;
        note.textContent = list.length
          ? params.get("kind") === "bulletin" ? tr("يمكنك تحديث الأخبار التالية أثناء القراءة.") : tr("افتح النص مجددًا عند تعديله في مدار.")
          : tr("لا توجد مواد متاحة لهذا التاريخ. جرّب يومًا آخر أو افتح نسخة محلية.");
      } catch (err) {
        if (current !== request || !panel.open) return;
        $("login").hidden = err.status !== 401;
        note.textContent =
          {
            401: tr("سجّل الدخول إلى مدار في المتصفح ثم اضغط تحديث."),
            403: tr("لا تسمح صلاحياتك بفتح هذا النص. راجع المحطة وصلاحيات الملقّن."),
            404: tr("المادة غير متاحة أو لا يوجد نص معتمد للقراءة. حدّث القائمة."),
            429: tr("طلبات كثيرة. انتظر قليلًا ثم أعد المحاولة."),
          }[err.status] || tr("تعذّر جلب البيانات من مدار. تحقّق من الاتصال أو افتح نسخة محلية.");
      } finally {
        clearTimeout(timeout);
        if (current === request) {
          current = null;
          $("find").disabled = false;
          list.disabled = !list.length;
          $("receive").disabled = !list.value;
        }
      }
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      void query(false);
    };
    list.onchange = () => {
      $("receive").disabled = !list.value;
    };
    $("date").oninput = $("kind").onchange = reset;
    $("receive").onclick = () => query(true);
    $("useLocal").onclick = () => {
      panel.close();
      files();
    };
    panel.onclose = reset;
    $("madar").onclick = $("chooseMadar").onclick = () => {
      if (follower()) return;
      if (playing) command("pause");
      if (!$("date").value) {
        const day = new Date();
        day.setMinutes(day.getMinutes() - day.getTimezoneOffset());
        $("date").value = day.toISOString().slice(0, 10);
      }
      $("replaceNote").hidden = !data;
      panel.showModal();
      void query(false);
    };
    const params = new URLSearchParams(location.search);
    const install = !sid("load") && params.get("install") === "1";
    webInstall(install);
    const kind = params.get("catalog");
    if (!install && !sid("load") && (kind === "bulletin" || kind === "episode")) {
      $("kind").value = kind;
      $("madar").click();
    }
  }
  function desktop() {
    const studioLabels = {offline:"بانتظار التشغيل",script:"تحقّق من النشرة",manual:"المتابعة معلّقة",
      ready:"متابعة التشغيل",story:"الفقرة غير متاحة",waiting:"جاهز للمتابعة"};
    const client = crypto.randomUUID();
    let ack = 0, saving = false, pending, saveTimer, interrupted = false;
    let connected = false;
    let changingLanguage = false;
    storeLanguage = async value => {
      changingLanguage = $("language").disabled = true;
      try {
        const r = await fetch("./language", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({client, language:value}), redirect:"error",
          signal: AbortSignal.timeout(3000), keepalive: true,
        });
        if (!r.ok) throw new Error("language");
      } catch {
        notice(tr("تعذّر حفظ اللغة. أعد المحاولة."));
      } finally {
        changingLanguage = $("language").disabled = false;
      }
    };
    async function flush() {
      if (!pending || saving || !connected || storageState !== "ready") return;
      const prefs = pending;
      pending = null;
      saving = true;
      try {
        const result = await fetch("./display-prefs", {
          method:"POST", headers:{"Content-Type":"application/json"},
          body: JSON.stringify({client,prefs}), redirect:"error",
          signal:AbortSignal.timeout(3000), keepalive: true
        });
        if (!result.ok) throw new Error("preferences");
      } catch {
        storageError();
      } finally {
        saving = false;
        if (pending) flush();
      }
    }
    storePortable = prefs => {
      pending = prefs;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flush,220);
    };
    window.addEventListener("pagehide",flush);
    async function openPreferences() {
      try {
        const result=await fetch("./display-prefs",{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(2000)});
        if (!result.ok) throw new Error("preferences");
        restore(await result.json());
        view();
        controls();
        publishScreens();
      } catch {
        blockStorage();
      }
    }
    openPreferences();
    $("madar").onclick = $("chooseMadar").onclick = async () => {
      try {
        const res = await fetch("./open-madar", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ client }),
          redirect: "error",
          signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) throw new Error("desktop");
        notice(tr("اختر النشرة أو الحلقة في نافذة برنامج ويندوز."));
      } catch {
        notice(tr("تعذّر فتح نافذة مدار. استخدم «فتح من مدار» في برنامج ويندوز أو افتح نسخة محلية."));
      }
    };
    // Retry only a lost transport response, using the same acknowledged command.
    // Stay inside the controller's 2100 ms lease even after a 300 ms disconnect delay.
    async function poll() {
      const started = clock();
      const payload = JSON.stringify({ client, ack, playing, blank, wpm, manual: settings.manual,
        title: data ? storyName(index) : "", selection: bulletinSource?.selection, studio:studioStatus });
      const request = timeout => fetch("./control", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: payload, signal: AbortSignal.timeout(timeout), redirect: "error"
      });
      try {
        return await request(900);
      } catch (error) {
        const remaining = Math.floor(1650 - (clock() - started));
        if (closing || remaining < 100) throw error;
        return request(remaining);
      }
    }
    async function receive() {
      if (closing) return;
      // Only the desktop controller on 127.0.0.1 uses this short interval.
      // Wait for each response before scheduling the next poll.
      let delay = 300;
      try {
        const started = clock();
        const r = await poll();
        if (r.status === 409) {
          command("pause");
          $("presenterControl").checked = false;
          $("presenterHelp").hidden = true;
          publishScreens();
          netLabel(tr("انتقل التحكم إلى نافذة أخرى"), true);
          return;
        }
        if (!r.ok) throw new Error("desktop");
        if (!connected) {
          connected = true;
          flush();
        }
        if (!changingLanguage) setLanguage(r.headers.get("X-Prompter-Language"));
        const reply = await r.json();
        for (const entry of reply.commands) {
          if (!Number.isSafeInteger(entry.id) || entry.id <= ack) continue;
          if (entry.action === "load") {
            try {
              // Echo Windows' compact GUID or a legacy hyphenated GUID exactly as supplied.
              const selection = typeof entry.selection === "string" &&
                /^(?:[0-9a-f]{32}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.test(entry.selection) ? entry.selection : null;
              load(entry.script, true, selection ? { selection } : null);
              $("notice").hidden = true;
              document.querySelector("dialog[open]")?.close();
            } catch {
              notice(tr("تعذّر فتح النسخة من مدار. تحقّق من النص ثم أعد المحاولة."));
            }
          } else if (entry.action === "reviewFile") {
            // A Windows drop is a candidate for review, never a load command.
            try {
              const bytes = Uint8Array.from(atob(entry.bytes), c => c.charCodeAt(0));
              reviewFiles([new File([bytes],entry.name)]);
            } catch { fileError("تعذّرت قراءة الملف. اختر ملفًا نصيًا بترميز UTF-8."); }
          } else if (entry.action === "refreshUpcoming") {
            if (bulletinSource?.selection && entry.selection === bulletinSource.selection) {
              try { refreshUpcoming(entry.script); }
              catch { notice(tr("تعذّر تحديث الأخبار التالية. بقي النص كما هو.")); }
            } else notice(tr("تغيّرت النسخة المفتوحة. لم تُحدّث الأخبار التالية."));
          } else command(entry.action);
          ack = entry.id;
        }
        const linked = studioAdvance();
        studioStatus = followStudio(clock()-started > 500 && reply.studio ? null : reply.studio);
        if (linked !== studioAdvance()) controls();
        netLabel(studioStatus ? tr(studioLabels[studioStatus]) : tr("كنترول ويندوز"));
        if (interrupted) {
          interrupted=false;
          if (!playing) notice(tr("عاد الاتصال. توقّفت القراءة لحماية موضعك. اضغط تشغيل للمتابعة."));
        }
        delay = 100;
      } catch {
        releaseStudio();
        if (playing) {
          interrupted=true;
          command("pause");
        }
        netLabel(tr("انقطع كنترول ويندوز"), true);
      }
      if (!closing) setTimeout(receive, delay);
    }
    receive();
  }
  let reviewedScript = null;
  function files() {
    if (playing) command("pause");
    reviewedScript = null;
    $("file").value = "";
    $("fileMessage").textContent = "";
    $("files").showModal();
  }
  function fileError(message) {
    if ($("files").open) $("fileMessage").textContent = tr(message);
    else notice(tr(message));
  }
  function fileProblem(file) {
    if (!file || !/\.(txt|json)$/i.test(file.name)) return "أفلت ملف TXT أو JSON واحدًا.";
    if (file.size > 4 * 1024 * 1024) return "اختر ملفًا أصغر من ٤ ميغابايت.";
  }
  const canDrop = () => !screenId && !remote && !playing && !closing &&
    !document.querySelector("dialog[open]:not(#files)");
  function reviewFiles(items) {
    if (screenId) return;
    if (!canDrop()) return fileError("أوقف القراءة وافصل المزامنة قبل إفلات الملف.");
    const problem = fileProblem(items.length === 1 ? items[0] : null);
    if (problem) return fileError(problem);
    if (!$("files").open) files();
    if ($("copy").value.trim() || $("file").files.length)
      return fileError("لديك نص أو ملف قيد المراجعة. أكمل المراجعة أولًا.");
    const selected = new DataTransfer();
    selected.items.add(items[0]);
    $("file").files = selected.files;
    reviewedScript = scriptNumber;
    $("fileMessage").textContent = "";
  }
  // Suppress browser navigation on file drops even on the glass or during playback.
  const fileDrag = event => Array.from(event.dataTransfer?.types || []).includes("Files");
  document.addEventListener("dragover", event => {
    if (!fileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = canDrop() ? "copy" : "none";
    document.body.classList.toggle("dropReady",canDrop());
  });
  document.addEventListener("dragleave", event => {
    if (!event.relatedTarget) document.body.classList.remove("dropReady");
  });
  document.addEventListener("drop", event => {
    document.body.classList.remove("dropReady");
    if (!fileDrag(event)) return;
    event.preventDefault();
    try { reviewFiles(event.dataTransfer.files); }
    catch { fileError("تعذّرت قراءة الملف. اختر ملفًا نصيًا بترميز UTF-8."); }
  },true);
  function input() {
    $("files").addEventListener("close", () => {
      if (!$("files").open) {
        reviewedScript = null;
        $("file").value = "";
      }
    });
    $("file").onchange = () => {
      reviewedScript = null;
      $("fileMessage").textContent = "";
    };
    $("open").onclick = $("import").onclick = files;
    $("queue").onclick = () => $("chapters").showModal();
    $("options").onclick = () => $("settings").showModal();
    $("connect").onclick = () => {
      syncUI();
      $("sync").showModal();
    };
    $("host").onclick = () => pair("host");
    $("join").onclick = () => pair("reader");
    $("leave").onclick = () => disconnect();
    $("room").oninput = syncUI;
    $("copyRoom").onclick = async () => {
      try {
        await navigator.clipboard.writeText($("room").value);
        $("pairNote").textContent = tr("نُسخ معرّف الجلسة.");
      } catch {
        $("room").select();
        $("pairNote").textContent = tr("انسخ المعرّف المحدد.");
      }
    };
    $("editor").onsubmit = async (e) => {
      e.preventDefault();
      const chosen = $("file").files[0],
        text = $("copy").value;
      try {
        if (chosen && fileProblem(chosen)) return fileError(fileProblem(chosen));
        if (chosen && text.trim()) throw new Error(tr("اختر ملفًا أو امسح النص الملصق أولًا."));
        if (text.length > 500000) throw new Error(tr("يتجاوز النص نصف مليون حرف. قسّمه إلى أكثر من جلسة."));
        if (!chosen && !text.trim()) throw new Error(tr("اختر ملفًا أو الصق النص."));
        const revision = reviewedScript ?? scriptNumber;
        let content = text;
        if (chosen) {
          try {
            content = new TextDecoder("utf-8",{fatal:true}).decode(await chosen.arrayBuffer());
            if (content.includes("\0")) throw new Error("binary");
          } catch { return fileError("تعذّرت قراءة الملف. اختر ملفًا نصيًا بترميز UTF-8."); }
        }
        if (!$("files").open || chosen !== $("file").files[0] || text !== $("copy").value) return;
        if (playing || follower() || revision !== scriptNumber || (reviewedScript !== null && remote))
          return fileError("تغيّرت جلسة القراءة. راجع النص قبل فتح الملف.");
        load(
          chosen && /\.json$/i.test(chosen.name)
            ? JSON.parse(content)
            : fromText(content, chosen?.name || tr("نص محلي")),
        );
        $("copy").value = "";
        $("file").value = "";
        $("files").close();
      } catch (err) {
        $("fileMessage").textContent =
          err instanceof SyntaxError ? tr("ملف التلقين غير صالح. تأكد من تصديره من مدار.") : err.message;
      }
    };
    $("save").onclick = () => {
      if (!data) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify({ ...data, active: index, showId:studioCopy?.showId })], { type: "application/json" }),
      );
      a.download = "Madar.prompter.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    };
    function customize(changes) {
      Object.assign(settings,changes);
      remember(changes);
      view();
      publishScreens();
    }
    for (const k of Object.keys(settings)) {
      if (k==="manual") continue;
      const field=inputOf(k);
      field.oninput=()=>customize({[k]:typeof settings[k]==="boolean"?field.checked:Number(field.value)});
    }
    for(const button of document.querySelectorAll("[data-distance]"))
      button.onclick=()=>customize(presets[button.dataset.distance]);
    $("fontUp").onclick=()=>resizeText(4);
    $("fontDown").onclick=()=>resizeText(-4);
    $("motion").onclick=()=>setMotion(!settings.manual);
    $("presenterControl").onchange=()=>{
      $("presenterHelp").hidden=!$("presenterControl").checked;
      publishScreens();
    };
    $("noteMode").onchange = () => {
      dismissed = false;
      renderCue();
      publishScreens();
    };
    $("hideNote").onclick = () => {
      dismissed = true;
      renderCue();
      publishScreens();
    };
    const selectedLayout = () => layouts[$("layoutList").selectedIndex];
    function applyLayout(settingsToApply, reset = false) {
      if (playing || remote || follower()) {
        $("layouts").open = true;
        layoutStatus("أوقف القراءة وافصل المزامنة قبل التطبيق.");
        $("layoutStatus").scrollIntoView({block:"center"});
        return;
      }
      if (reset) {
        layouts = layouts.map(row=>({...row,startup:false}));
        renderLayouts();
        $("presenterControl").checked=false;
        $("presenterHelp").hidden=true;
        $("noteMode").value="control";
      }
      restoreDisplay(settingsToApply);
      remember();
      view();
      update();
      layoutStatus(reset ? "تمت استعادة إعدادات المصنع. بقيت التخطيطات المحفوظة." : "تم تطبيق التخطيط.");
    }
    renderLayouts();
    $("layoutList").onchange = () => { renderLayouts(); layoutStatus(""); };
    $("saveLayout").onclick = () => {
      const name = $("layoutName").value.trim();
      if (!layoutName(name) || layouts.some(row=>row.name === name))
        return layoutStatus("اكتب اسمًا مختلفًا من ١ إلى ٣٦ حرفًا.");
      if (layouts.length >= 8) return layoutStatus("يمكن حفظ ثمانية تخطيطات. احذف أحدها أولًا.");
      layouts.push({name, prefs:snapshot(), startup:false});
      $("layoutName").value = "";
      layoutStatus("");
      renderLayouts(layouts.length-1);
      remember({});
    };
    $("applyLayout").onclick = () => { if (selectedLayout()) applyLayout(selectedLayout().prefs); };
    $("defaultLayout").onclick = () => {
      const active = selectedLayout();
      if (!active) return;
      layouts = layouts.map(row=>({...row, startup:row===active && !row.startup}));
      layoutStatus("");
      renderLayouts();
      remember({});
    };
    $("deleteLayout").onclick = () => {
      if (!selectedLayout()) return;
      if (!confirmDelete) {
        $("deleteLayout").textContent = tr("تأكيد الحذف");
        confirmDelete = true;
        return;
      }
      layouts.splice($("layoutList").selectedIndex,1);
      layoutStatus("");
      renderLayouts();
      remember({});
    };
    $("settings").addEventListener("close",()=>renderLayouts());
    $("resetLayout").onclick=()=>{
      applyLayout({...defaults, wpm:130},true);
    };
    $("full").onclick = full;
    $("toggle").onclick = primaryAction;
    $("blank").onclick = () => command(blank ? "show" : "black");
    for (const [k, a] of Object.entries({
      prev: "prev",
      next: "next",
      restart: "restart",
    }))
      $(k).onclick = () => command(a);
    $("down").onclick=()=>command(settings.manual?"lineUp":"slower");
    $("up").onclick=()=>command(settings.manual?"lineDown":"faster");
    $("speed").oninput = (e) => command("speed", Number(e.target.value));
    $("seek").oninput = (e) => command("seek", (count * Number(e.target.value)) / 1000);
    if (portable) desktop();
    else if (!fileMode) catalog();
    else {
      $("madar").hidden = true;
      $("intro").textContent =
        tr("أفلت ملف TXT أو JSON هنا أو الصق النص. لجلب نشرة مباشرة شغّل برنامج ويندوز أو افتح الملقّن داخل مدار.");
      $("import").classList.add("primary");
    }
    window.addEventListener("pagehide", () => {
      closing = true;
      refreshRequest?.abort();
      disconnect();
      for (const win of screens.values()) win.close();
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) location.reload();
    });
  }
  function motionInputs(){
    const allowed = () => screenId ? presenterAllowed && !blank && clock()-lastFrame<=3600 : !follower();
    window.addEventListener("keydown", (e) => {
      if (
        !allowed() || e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        document.querySelector("dialog[open]") ||
        e.target.matches("input,textarea,select")
      )
        return;
      if (e.key === " " && e.target.matches("button")) return;
      if (!screenId && (e.key === "+" || e.key === "-" || e.code === "KeyM")) {
        e.preventDefault();
        if (e.code === "KeyM") { if (!e.repeat) setMotion(!settings.manual); }
        else resizeText(e.key==="+"?4:-4);
        return;
      }
      const act = {
        " ": e.repeat ? "primaryRepeat" : "primary",
        ArrowRight: language === "en" ? "next" : "prev",
        ArrowLeft: language === "en" ? "prev" : "next",
        ArrowUp: "keyUp",
        ArrowDown: "keyDown",
        PageDown: "lineDown",
        PageUp: "lineUp",
        Home: "restart",
      }[e.key];
      if (!act) return;
      e.preventDefault();
      if (!e.repeat || ["primaryRepeat","keyUp","keyDown","lineDown","lineUp"].includes(act)) trigger(act);
    });
    const stage = $("stage");
    const perPixel = () =>
      count / (Math.max(1, lines.length) * parseFloat(getComputedStyle($("paper")).lineHeight));
    stage.addEventListener(
      "wheel",
      (e) => {
        if (e.ctrlKey || !count || !allowed() || e.target.closest("#noteBar")) return;
        e.preventDefault();
        trigger("seek", word + e.deltaY * (e.deltaMode ? 18 : 1) * perPixel());
      },
      { passive: false },
    );
    let drag, tap;
    stage.onpointerdown = (e) => {
      if (!count || !allowed() || !e.isPrimary || e.button !== 0 || e.target.closest("#noteBar")) return;
      clearTimeout(tap);
      if (!screenId) command("pause");
      stage.setPointerCapture(e.pointerId);
      drag = { y: e.clientY, word, id: e.pointerId, moved:false };
    };
    stage.onpointermove = (e) => {
      if (drag?.id !== e.pointerId || !allowed()) return;
      const dy=drag.y-e.clientY;
      if (!drag.moved && Math.abs(dy)<4) return;
      drag.moved=true;
      trigger("seek",drag.word + dy*perPixel()*(screenId && settings.vertical?-1:1));
    };
    stage.onpointerup=e=>{
      if (screenId && allowed() && drag?.id===e.pointerId && !drag.moved && e.pointerType==="touch"){
        const at=index,revision=scriptNumber;
        tap=setTimeout(()=>{if (index===at && scriptNumber===revision && allowed()) primaryAction();},320);
      }
    };
    stage.addEventListener("dblclick",()=>clearTimeout(tap));
    stage.onlostpointercapture = () => {
      drag = null;
    };
  }
  if (!screenId && !portable) {
    try { setLanguage(localStorage.getItem(languageKey)); } catch {}
    try {
      lastWebValue = localStorage.getItem(displayKey);
      restore(lastWebValue === null ? {} : JSON.parse(lastWebValue));
    } catch { blockStorage(); }
  }
  if (!screenId) input();
  motionInputs();
  view();
  controls();
  new ResizeObserver(measure).observe($("reading"));
  document.fonts.ready.then(measure);
  document.addEventListener("visibilitychange", () => {
    tick = clock();
  });
  requestAnimationFrame(frame);
})();
