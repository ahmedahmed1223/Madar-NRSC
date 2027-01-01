import { HELP_ARTICLES } from "../content/help";
import { normalizeSearchText, scoreFields } from "../shared/arabicSearch";
import { moduleForScreen } from "../shared/moduleAccess";
import { findUserRole } from "../shared/rbac";
import { canOpenScreen } from "../shared/screens";
import type { AuthContext } from "./auth";
import { moduleAllowed } from "./moduleAccess";

type GuideTopic = {
	id: string;
	excerpt: string;
	keywords: string[];
	screen?: string;
	permissions?: string[];
};

// The full help bundle has material for administrators and broadcast operators;
// its audience/relevance labels are not an access policy. Only these explicitly
// reviewed topic excerpts are eligible to be searched or sent by the assistant.
const topics: readonly GuideTopic[] = [
	{
		id: "admin",
		excerpt: "«الإعدادات العامة» مقسمة إلى: المؤسسة والفريق، تصنيفات الأخبار، الوكالات والمصادر (وربط خلاصات المصادر)، والبيانات.",
		keywords: ["أجد الإعدادات العامة", "أضبط إعدادات المؤسسة والفريق"],
		screen: "settings",
		permissions: ["system.settings"],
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
	// A finite, explicit read intent. This never dispatches actions from guide prose.
	const prefix =
		/^(?:دليل(?: الاستخدام)?|ابحث في الدليل(?: عن)?|كيف)(?: |$)/.exec(
			normalized,
		);
	if (prefix) return normalized.slice(prefix[0].length).trim();
}

function screenAllowed(auth: AuthContext, screen: string) {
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

export function answerAssistantGuide(auth: AuthContext, query: string) {
	if (!screenAllowed(auth, "help"))
		return { kind: "unavailable" as const, intent: "guide-help" as const };
	if (query.length < 2) return { kind: "guide-query-required" as const };

	const ranked = topics
		.flatMap((topic) => {
			// Elect eligible candidates before doing any matching or computing scores:
			// hidden topics must not act as a title/count/existence oracle.
			if (
				(topic.screen && !screenAllowed(auth, topic.screen)) ||
				topic.permissions?.some((permission) => !auth.can(permission))
			)
				return [];
			const article = HELP_ARTICLES.find((entry) => entry.id === topic.id);
			// A changed article never silently replaces a reviewed excerpt.
			if (
				!article?.sections.some((section) =>
					section.steps.includes(topic.excerpt),
				)
			)
				return [];
			const score = scoreFields(
				query,
				article.title,
				topic.keywords,
				topic.excerpt,
			);
			if (score === null) return [];
			return [
				{
					score,
					id: topic.id,
					title: article.title,
					text: topic.excerpt,
					path: "/help/" + encodeURIComponent(topic.id),
				},
			];
		})
		.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

	if (!ranked.length) return { kind: "guide-no-results" as const };
	return {
		kind: "guide-results" as const,
		matches: ranked.slice(0, 3).map(({ score: _score, ...source }) => source),
	};
}
