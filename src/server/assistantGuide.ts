import { HELP_ARTICLES } from "../content/help";
import { GUIDE_CHAPTERS } from "../content/userGuide";
import { ADD_WORK_LOG_GUIDE, PROJECT_WORK_GUIDE, ROSTER_LEAVE_GUIDE } from "../content/guideSharedCopy";
import { guideProcedure, screenGuideQuery } from "../shared/assistantGuideIntent";
import { assignedWorkOnly } from "../shared/assignedWork";
import { normalizeSearchText, scoreFields } from "../shared/arabicSearch";
import { moduleForScreen } from "../shared/moduleAccess";
import { findUserRole } from "../shared/rbac";
import { canOpenScreen } from "../shared/screens";
import type { AuthContext } from "./auth";
import { moduleAllowed } from "./moduleAccess";
import { managementAllowed } from "./managementScope";
import { workLogMonitoring } from "./workLogMonitoring";
import type { NewsroomDatabase } from "./db";

type GuideTopic = {
	id: string;
	excerpt: string;
	keywords: string[];
	screen?: string;
	permissions?: string[];
};

const guideEntries = new Map(GUIDE_CHAPTERS.flatMap(chapter => chapter.entries.map(entry => [entry.id, entry] as const)));

function reviewedSource(topic: GuideTopic) {
	if (topic.id.startsWith("screen-")) {
		const entry = guideEntries.get(topic.id);
		if (!entry || !topic.screen || !entry.screens.includes(topic.screen)) return;
		const approved = entry.body.some(block =>
			(block.kind === "p" && block.text === topic.excerpt) ||
			(block.kind === "screens" && block.items.some(item => item.screen === topic.screen && item.text === topic.excerpt)) ||
			((block.kind === "list" || block.kind === "steps") && block.items.includes(topic.excerpt)));
		if (approved) return { title: entry.title, path: "/guide/" + topic.id };
		return;
	}
	const article = HELP_ARTICLES.find(entry => entry.id === topic.id);
	if (article?.sections.some(section => section.steps.includes(topic.excerpt))) {
		return { title: article.title, path: "/help/" + topic.id };
	}
}

// The full help bundle has material for administrators and broadcast operators;
// its audience/relevance labels are not an access policy. Only these explicitly
// reviewed topic excerpts are eligible to be searched or sent by the assistant.
const topics: readonly GuideTopic[] = [
	{
		id: "screen-messages", screen: "messages",
		excerpt: "من «البحث في المحادثة» ابحث بالعربية في النص والأسماء والمرفقات، أو اختر الوسائط أو الملفات أو الروابط. استخدم «متابعة البحث في رسائل أقدم» لتوسيع النتائج.",
		keywords: ["أبحث في المراسلات", "البحث في المحادثة", "رسائل أقدم"],
	},
	{
		id: "screen-work-focus", screen: "work-focus",
		excerpt: "افتح «عملي ← المحددات» لمراجعة أولويات اليوم والمواضيع الممتدة والأرشيف. يستطيع المسؤول إنشاء محدد لمحطة أو قسم، وتحديد الفترة والنتيجة المتوقعة.",
		keywords: ["أجد المحددات", "أولويات اليوم", "مراجعة المواضيع"],
	},
	{
		id: "screen-help", screen: "whats-new",
		excerpt: "في «ما الجديد» اختر «العام والمتاح لدوري» للوصول إلى التغييرات المناسبة لحسابك، أو افتح المحفوظات على هذا الجهاز.",
		keywords: ["عرض المحفوظات", "ما الجديد لدوري"],
	},
	{
		id: "getting-started",
		excerpt: "في القائمة الجانبية اختر «مبسّط» ثم «تخصيص القائمة المبسّطة». ابحث عن شاشة متاحة، أضفها ورتّبها بالمقبض أو الأسهم. اضغط «حفظ الترتيب» قبل الإغلاق.",
		keywords: ["تخصيص القائمة المبسطة", "أرتب اختصاراتي"],
	},
	{
		id: "screen-dashboard", screen: "dashboard",
		excerpt: "ما يخصك الآن في صفحة واحدة. تتغير محتوياتها بحسب دورك وقسمك.",
		keywords: ["محتوى الرئيسية", "لوحة القيادة"],
	},
	{
		id: "screen-work-log", screen: "work-log", permissions: ["tasks.view"],
		excerpt: "يضم سجل العمل ثلاثة تبويبات. افتح «إضافة إنجاز» للتسجيل، و«الإنجازات السابقة» لمراجعة ما حُفظ اليوم أو في الفترات الماضية، و«تقرير إنجازي» لتصفية تقريرك حسب الفترة والمصدر والحالة.",
		keywords: ["أسجل إنجازي", "أضيف إنجازا", "تصفية الإنجازات السابقة", "تقرير إنجازي"],
	},
	{
		id: "screen-work-log", screen: "work-log", permissions: ["tasks.view"],
		excerpt: ADD_WORK_LOG_GUIDE,
		keywords: ["إضافة إنجاز", "حفظ الدفعة", "تسجيل إنجاز"],
	},
	{
		id: "screen-work-log", screen: "work-log-reports", permissions: ["tasks.view", "workLog.view"],
		excerpt: "لمتابعة إنجازات زميل افتح «متابعة سجل العمل» وحدّد الفترة والقسم. في فلتر «الموظف» اكتب جزءًا من الاسم ثم اختر الحساب من النتائج. عند تشابه الأسماء راجع محطة الموظف وقسمه قبل مراجعة سجلاته.",
		keywords: ["أتابع إنجازات موظف", "متابعة سجل العمل", "فلتر الموظف"],
	},
	{
		id: "screen-reports", screen: "reports",
		excerpt: "من «التقارير» افتح «لوحة الإدارة والتشغيل». على الهاتف اضغط «كل التقارير» وابحث باسم التقرير. اختر النوع والفترة، ثم افتح «التصفية» لتحديد محطة أو أكثر والقسم والموظف والوحدة حسب الصلاحية.",
		keywords: ["أختار محطة التقرير", "أصفي تقرير القسم", "تقارير الإدارة"],
	},
	{
		id: "screen-work-projects", screen: "work-projects", permissions: ["projects.view"],
		excerpt: PROJECT_WORK_GUIDE[0],
		keywords: ["أفتح مشروعا", "مشاريعي", "لوحة المشاريع"],
	},
	{
		id: "screen-news", screen: "news", permissions: ["news.view"],
		excerpt: "الفلاتر: الكاتب، التاريخ، القسم، المصدر، الأولوية، وعدد الأعمدة. احفظ مجموعة فلاتر باسم تختاره لتعود إليها من حسابك.",
		keywords: ["أحفظ فلاتر الأخبار", "تصفية الأخبار حسب الكاتب"],
	},
	{
		id: "screen-bulletins", screen: "bulletins",
		excerpt: "في «مساحة العمل»، اختر الأعمال التي تنتظر اعتمادك أو التي تحتاج إلى متابعة. تفتح الأزرار جدول النشرة أو الفقرة أو قسم التحقق من الجاهزية بحسب بند العمل وصلاحياتك.",
		keywords: ["أتابع جاهزية النشرة", "متابعة النشرات"],
	},
	{
		id: "screen-episodes", screen: "episodes",
		excerpt: "أعلى مساحة العمل: «جاهزية البث» و«عرض النواقص»، و«خطة الوقت»، و«حالة الحلقة».",
		keywords: ["أعرض نواقص الحلقة", "جاهزية الحلقة", "خطة الوقت"],
	},
	{
		id: "screen-programs", screen: "programs",
		excerpt: "«فتح ملف البرنامج»: حلقاته وفريقه والقالب المحفوظ لحلقاته.",
		keywords: ["أجد حلقات البرنامج", "ملف البرنامج"],
	},
	{
		id: "screen-cards", screen: "cards", permissions: ["cards.view"],
		excerpt: "«مهامي»: مهامك المفتوحة في كل التكليفات، وما هو «متاحة لمحطتك — استلمها» أو «متاحة لقسمك — استلمها». المعادة للتعديل أولاً، ثم المتعطلة، ثم المتأخرة.",
		keywords: ["أجد مهام التكليفات", "استلام تكليف"],
	},
	{
		id: "screen-requests", screen: "requests", permissions: ["requests.create"],
		excerpt: "«طلب جديد»: النوع، العنوان، التفاصيل، الأولوية، والخبر أو الحلقة المرتبطة.",
		keywords: ["أنشئ طلب قسم", "أطلب المونتاج"],
	},
	{
		id: "screen-media", screen: "media", permissions: ["media.upload"],
		excerpt: "اختر «رفع مادة وسائط جديدة». انقل ملفًا من الجهاز أو أدخل رابطًا مباشرًا. راجع العنوان والنوع والمدة والوسوم والوصف، ثم اضغط «حفظ في مكتبة مدار».",
		keywords: ["أرفع ملفا", "رفع فيديو", "حفظ مادة وسائط"],
	},
	{
		id: "screen-media-archive", screen: "media-archive", permissions: ["media.view"],
		excerpt: "افتح «الوسائط والموارد ← الأرشيف». اختر مواد الأرشيف أو ملفات التخزين أو البحث داخل التفريغ، حسب الخيارات الظاهرة لحسابك.",
		keywords: ["أبحث في التفريغ", "أرشيف الوسائط"],
	},
	{
		id: "roster", screen: "my-roster",
		excerpt: ROSTER_LEAVE_GUIDE[0],
		keywords: ["أطلب إجازة", "طلب إجازة", "جدول دوامي"],
	},
	{
		id: "role-screens", screen: "users", permissions: ["users.view", "users.manage_roles_permissions"],
		excerpt: "«المستخدمون والصلاحيات» ← تبويب الأدوار ← تعديل الدور ← «الصفحات التي يفتحها هذا الدور».",
		keywords: ["أختار صفحات الدور", "تحديد الصفحات المسموحة للدور"],
	},
	{
		id: "admin",
		excerpt: "«الإعدادات العامة» مقسمة إلى: المؤسسة والفريق، تصنيفات الأخبار، الوكالات والمصادر (وربط خلاصات المصادر)، والبيانات.",
		keywords: ["أجد الإعدادات العامة", "أضبط إعدادات المؤسسة والفريق"],
		screen: "settings",
		permissions: ["system.settings"],
	},
	{
		id: "screen-settings", screen: "settings", permissions: ["system.settings"],
		excerpt: "ابحث باسم قسم الإعدادات أو باسم الأداة التي تريدها مثل «دروب بوكس»، «اعتماد الإنجاز» أو «تحديث الإصدار». تصف كل نتيجة ما ستجده داخلها. على الجوال يمكنك أيضًا اختيار القسم مباشرة من القائمة.",
		keywords: ["البحث داخل الإعدادات", "أبحث عن إعداد"],
	},
	{
		id: "getting-started",
		excerpt:
			"من قائمة حسابك (أعلى الشاشة) يمكنك تغيير كلمة المرور وتفعيل التحقق بخطوتين عبر تطبيق المصادقة على هاتفك.",
		keywords: ["حساب كلمة المرور", "التحقق بخطوتين", "المصادقة"],
	},
	{
		id: "alerts",
		excerpt: "من قائمة حسابك أو أسفل قائمة الجرس اختر «تنبيهاتي».",
		keywords: ["إعدادات تنبيهاتي", "تفضيلات التنبيهات", "تنبيهات حسابي"],
		screen: "alerts",
	},
	{
		id: "mobile-offline",
		excerpt:
			"عندما يعرض المتصفح خيار «تثبيت مدار»، اضغط عليه. على iPhone أو iPad افتح مدار في Safari، ثم اختر «مشاركة» و«إضافة إلى الشاشة الرئيسية».",
		keywords: ["تثبيت مدار على الجوال", "آيفون أندرويد سفاري"],
	},
	{
		id: "search-guide",
		excerpt:
			"افتح زر البحث في الشريط العلوي أو Ctrl+K، واكتب كلمة مميزة من العنوان أو الاسم. النتائج تشمل الأخبار والبرامج والحلقات والضيوف والمهام.",
		keywords: ["أجد مادة", "نتائج البحث", "Ctrl K"],
	},
	{
		id: "draft-recovery",
		excerpt:
			"بعد تحديث عرضي، افتح النموذج نفسه بالحساب نفسه. إذا ظهرت «استُعيدت مسودة محلية» راجع القيم ثم احفظ لدى الخادم.",
		keywords: ["استعادة مسودتي", "استرجاع المسودة المحلية"],
	},
	{
		id: "tasks",
		excerpt:
			"راجع المهمة في القائمة واستخدم التصفية والبحث لمتابعة المتأخر أو ما يخصك. على الهاتف قد تحتاج إلى تمرير منطقة الجدول أفقياً لرؤية الأفعال.",
		keywords: ["متابعة مهمة", "أجد مهامي", "المهام المتأخرة"],
		screen: "tasks",
		permissions: ["tasks.view"],
	},
	{
		id: "shift-handover",
		excerpt:
			"قراءة التسليم ليست استلاماً. عضو الوردية المستلمة يضغط «تأكيد الاستلام» بنفسه، ولا يستطيع المؤلف استلام تسليمه أو المدير انتحال زميل.",
		keywords: ["تسليم الوردية", "تأكيد استلام الوردية"],
		screen: "roster",
		permissions: ["handover.view"],
	},
	{
		id: "write-story",
		excerpt:
			"من «إنشاء جديد» اختر «خبر صحفي جديد»، أو «إنشاء خبر جديد» في صفحة الأخبار.",
		keywords: ["كتابة خبر", "أكتب خبرًا", "إنشاء خبر صحفي"],
		screen: "news-editor",
		permissions: ["news.view", "news.create"],
	},
];

export function assistantGuideQuery(question: unknown): string | undefined {
	if (typeof question !== "string" || question.length > 160) return;
	const normalized = normalizeSearchText(question);
	const procedure = guideProcedure(normalized);
	if (procedure) return procedure;
	// A finite, explicit read intent. This never dispatches actions from guide prose.
	const prefix =
		/^(?:دليل(?: الاستخدام)?|ابحث في الدليل(?: عن)?|كيف)(?: |$)/.exec(
			normalized,
		);
	if (prefix) return normalized.slice(prefix[0].length).trim().replace(/ في مدار$/, "");
}

function screenAllowed(auth: AuthContext, screen: string) {
	if (screen === "messages" && assignedWorkOnly(auth.can)) return false;
	const module = moduleForScreen(screen);
	return (
		(!module || moduleAllowed(auth, module)) &&
		canOpenScreen(
			screen,
			findUserRole(auth.user, auth.roles),
			auth.can,
			auth.user.role === "SUPER_ADMIN",
		)
	);
}

export function answerAssistantGuide(db: NewsroomDatabase, auth: AuthContext, query: string, screen?: unknown) {
	if (!screenAllowed(auth, "help"))
		return { kind: "unavailable" as const, intent: "guide-help" as const };
	if (query.length < 2) return { kind: "guide-query-required" as const };

	const contextual = screenGuideQuery(query);
	const selected = screen === "episode-workspace" ? "episodes" : screen === "program-detail" ? "programs" : screen;
	const ranked = topics
		.flatMap((topic) => {
			// Elect eligible candidates before doing any matching or computing scores:
			// hidden topics must not act as a title/count/existence oracle.
			if (
				(contextual && (!selected || topic.screen !== selected)) ||
				(topic.screen === "work-log-reports" ? !workLogMonitoring(db, auth).available :
					topic.screen && !screenAllowed(auth, topic.screen)) ||
				(topic.screen === "reports" && !managementAllowed(db, auth)) ||
				topic.permissions?.some((permission) => !auth.can(permission))
			)
				return [];
			const article = reviewedSource(topic);
			if (!article) return [];
			const score = contextual ? 0 : scoreFields(
				query,
				article.title,
				topic.keywords,
				topic.excerpt,
			);
			if (score === null) return [];
			return [
				{
					score,
					exact: !contextual && topic.keywords.some(keyword => normalizeSearchText(keyword) === query),
					id: topic.id,
					title: article.title,
					text: topic.excerpt,
					path: article.path,
				},
			];
		})
		.sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || a.id.localeCompare(b.id));

	if (!ranked.length) return { kind: "guide-no-results" as const };
	return {
		kind: "guide-results" as const,
		matches: ranked.filter((result, index) => ranked.findIndex(item => item.path === result.path) === index)
			.slice(0, contextual ? 1 : 3).map(({ score: _score, exact: _exact, ...source }) => source),
	};
}
