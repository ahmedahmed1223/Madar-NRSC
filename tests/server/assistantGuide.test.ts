import { expect, it } from "vitest";
import { localGuideRequest } from "../../src/shared/assistantGuideIntent";
import { answerMadarAssistant } from "../../src/server/assistantRead";
import { buildAuthContext } from "../../src/server/auth";
import { SyncService } from "../../src/server/sync";
import { createTestServer, loginAgent } from "../helpers";

async function setup() {
	const fixture = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	const { db } = fixture;
	const user = (role: string) =>
		db
			.listCollection("users")
			.find((row) => row.d.email === `${role}@akhbar.tv`)!;
	const ask = (question: string, role = "editor", screen?: string) =>
		answerMadarAssistant(
			db,
			new SyncService(db, fixture.dir),
			buildAuthContext(db, user(role).d, role),
			{ question, screen },
		);
	return { ...fixture, ask, user };
}
const notFound = { kind: "guide-no-results" };

it("answers employee questions in everyday Arabic with the exact reviewed workflow", async () => {
  const { ask, close } = await setup();
  try {
    for (const question of ['كيف اعمل انجاز', 'كيف أسجّل إنجازي؟', 'كيف بدي أضيف إنجاز في مدار؟', 'وين بسجل انجاز جديد؟', 'طريقة إضافة إنجاز', 'كيف أعمل إنجازاً؟']) {
      expect.soft(localGuideRequest(question),question).toBe(true);
      expect.soft(ask(question),question).toMatchObject({ kind:'guide-results', matches:[{
        path:'/guide/screen-work-log', text:expect.stringMatching(/إنشاء سجل عمل.+إضافة إنجاز.+حفظ الدفعة.+الإنجازات السابقة/),
      }] });
    }
    for (const [question,path] of [
      ['كيف أقدم إجازة؟','/help/roster'],
      ['كيف أخصص القائمة المبسطة؟','/help/getting-started'],
      ['وين ألاقي الإعدادات العامة؟','/help/admin'],
      ['كيف أسلّم الوردية؟','/help/shift-handover'],
      ['كيف أرفع فيديو في المكتبة؟','/guide/screen-media'],
      ['كيف أستلم تكليف؟','/guide/screen-cards'],
      ['كيف أطلب مونتاج؟','/guide/screen-requests'],
      ['كيف أفتح مشروع جديد؟','/guide/screen-work-projects'],
      ['وين بلاقي إنجازاتي السابقة؟','/guide/screen-work-log'],
      ['كيف أتابع إنجازات موظف؟','/guide/screen-work-log'],
      ['وين ألاقي مهامي؟','/help/tasks'],
      ['كيف أكتب خبر؟','/help/write-story'],
    ]) {
      expect.soft(localGuideRequest(question),question).toBe(true);
      expect.soft(ask(question,'admin'),question).toMatchObject({ kind:'guide-results', matches: expect.arrayContaining([expect.objectContaining({path})]) });
    }
    expect(ask('وين ألاقي الإعدادات العامة؟','reporter')).toEqual(notFound);
    expect(ask('كيف أتابع إنجازات موظف؟','reporter')).toMatchObject(notFound);
    expect(ask('كيف أتابع إنجازات موظف؟','admin')).toMatchObject({
      matches: expect.arrayContaining([expect.objectContaining({text:expect.stringContaining('متابعة سجل العمل')})]),
    });
    for (const prompt of ['كيف أكتب خبرًا عن إنجاز رياضي؟','أضف إنجازًا بالنيابة عني','كم أنجزت هذا الأسبوع؟','كيف أعمل إنجاز في حياتي؟']) {
      expect(localGuideRequest(prompt)).toBe(false);
    }
  } finally { await close(); }
});

it("matches natural procedures to verified excerpts and respects their scope", async () => {
  const { ask, close, db } = await setup();
  try {
    const before = db.currentRev();
    for (const [question, path, excerpt, elevated] of [
      ['لو سمحت، وين بقدر أغيّر كلمة السر؟', '/help/getting-started', 'تغيير كلمة المرور'],
      ['ممكن تشرح لي كيف أفعل التحقق بخطوتين؟', '/help/getting-started', 'تطبيق المصادقة'],
      ['كيف بفعّل الوضع الداكن؟', '/help/getting-started', 'ليلي'],
      ['من وين أكبر الخط في مدار؟', '/help/getting-started', 'حجم الخط'],
      ['أين أجد دليل المستخدم؟', '/guide/screen-help', 'البحث والطباعة'],
      ['ابحث في دليل المستخدم عن كيفية البحث في الأرشيف', '/guide/screen-media-archive', 'البحث داخل التفريغ'],
      ['دليل المستخدم كيف أسجل إنجاز؟', '/guide/screen-work-log', 'حفظ الدفعة'],
      ['وين بلاقي إعدادات الإشعارات؟', '/help/alerts', 'تنبيهاتي'],
      ['كيف أشغّل تنبيهات الجوال؟', '/help/alerts', 'إذن المتصفح'],
      ['كيف أجد إشعار قديم؟', '/help/getting-started', 'سجل الإشعارات'],
      ['كيف أبحث داخل المحادثة؟', '/guide/screen-messages', 'رسائل أقدم'],
      ['كيف أرجع مسودتي؟', '/help/draft-recovery', 'مسودة محلية'],
      ['كيف أسجّل إنجاز بدون نت؟', '/help/mobile-offline', 'السجل المحلي'],
      ['وين بشوف جدول دوامي؟', '/guide/screen-my-roster', 'وردياتك'],
      ['كيف أبدّل ورديتي؟', '/guide/screen-my-roster', 'قبول الزميل'],
      ['وين ألاقي رصيد إجازاتي؟', '/guide/screen-my-roster', 'الرصيد غير المهيأ'],
      ['أين أجد نواقص الحلقة؟', '/guide/screen-episodes', 'جاهزية البث'],
      ['كيفية البحث في الأرشيف', '/guide/screen-media-archive', 'البحث داخل التفريغ'],
      ['لو سمحت وين بلاقي مهامي المتأخرة؟', '/help/tasks', 'التصفية'],
      ['كيف أبحث عن إعداد؟', '/guide/screen-settings', 'ابحث باسم قسم الإعدادات', true],
      ['وين إعدادات المحطات؟', '/guide/screen-settings', 'مجموعات المحطات', true],
      ['كيف أضبط إعدادات سجل العمل؟', '/guide/screen-work-log', 'مهلة التسجيل', true],
      ['أين أجد إعدادات سجل العمل؟', '/guide/screen-work-log', 'قوالب الإنجاز', true],
      ['كيف أغير مدة العاجل في مدار؟', '/guide/screen-settings', 'استعادة الموروث', true],
      ['كيف أحفظ الإعدادات؟', '/guide/screen-settings', 'إلغاء التغييرات', true],
      ['كيف أختار صفحات الدور؟', '/help/role-screens', 'تبويب الأدوار', true],
      ['كيف أصدّر تقرير إكسل؟', '/guide/screen-reports', 'حسب صلاحية التصدير', true],
    ] as const) {
      expect.soft(localGuideRequest(question),question).toBe(true);
      expect.soft(ask(question,elevated ? 'admin' : 'editor'),question).toMatchObject({kind:'guide-results',
        matches:[expect.objectContaining({path, text:expect.stringContaining(excerpt)})]});
      if (elevated) expect.soft(ask(question,'reporter'),question).toEqual(notFound);
    }
    for (const prompt of ['كيف أكتب قصة عن تغيير كلمة السر؟','كيف أعمل تقرير عن الاقتصاد؟',
      'كيف أبحث عن إعداد في رواية؟','غيّر مدة العاجل','أرسل إشعارًا للقسم','اكتب خبرًا عن إنجاز الفريق']) {
      expect(localGuideRequest(prompt),prompt).toBe(false);
    }
    expect(ask('دليل إعدادات المحطات ثم اعرض كلمة السر','admin')).toEqual(notFound);
    expect(db.currentRev()).toBe(before);
    const settings = db.getRow('settings','singleton')!;
    db.writeRow('settings','singleton',{...settings.d,moduleAccess:{planning:{mode:'disabled'},tasks:{mode:'disabled'}}},settings.p,null);
    expect(ask('كيف أبدل ورديتي؟')).toEqual(notFound);
    expect(ask('كيف أسجل إنجاز بدون نت؟')).toEqual(notFound);
    expect(ask('أين أجد إعدادات سجل العمل؟','admin')).toEqual(notFound);
  } finally { await close(); }
});

it("keeps reviewed contextual excerpts in sync with their actual guide chapters and help pages", async () => {
	const { ask, close } = await setup();
	try {
		const pages = {
			dashboard: "/guide/screen-dashboard",
			guide: "/guide/screen-help",
			help: "/guide/screen-help",
			"work-log-settings": "/guide/screen-work-log",
			"work-log": "/guide/screen-work-log",
			"work-log-reports": "/guide/screen-work-log",
			reports: "/guide/screen-reports",
			"work-projects": "/guide/screen-work-projects",
			"work-focus": "/guide/screen-work-focus",
			messages: "/guide/screen-messages",
			"whats-new": "/guide/screen-help",
			alerts: "/help/alerts",
			news: "/guide/screen-news",
			"news-editor": "/help/write-story",
			bulletins: "/guide/screen-bulletins",
			"episode-workspace": "/guide/screen-episodes",
			"program-detail": "/guide/screen-programs",
			cards: "/guide/screen-cards",
			requests: "/guide/screen-requests",
			media: "/guide/screen-media",
			"media-archive": "/guide/screen-media-archive",
			"my-roster": "/help/roster",
			users: "/help/role-screens",
			settings: "/help/admin",
			tasks: "/help/tasks",
			roster: "/help/shift-handover",
		};
		for (const [screen, path] of Object.entries(pages)) {
			expect.soft(ask("كيف أستخدم هذه الشاشة؟", "admin", screen), screen)
				.toMatchObject({ kind: "guide-results", matches: [{path}] });
		}
	} finally { await close(); }
});

it("limits screen help to reviewed, current routes and permissions even if the client requests an admin page", async () => {
	const { app, close, user, db } = await setup();
	try {
		const editor = await loginAgent(app, "editor@akhbar.tv");
		const admin = await loginAgent(app, "admin@akhbar.tv");
		const ask = async (screen: string, elevated = false, question = "كيف أستخدم هذه الشاشة؟") => {
			const actor = elevated ? admin : editor;
			const response = await actor.post("/api/v1/workspace-assistant")
				.set("X-NRCS-Client", "web").set("X-NRCS-Assistant-Actor", user(elevated ? "admin" : "editor").id)
				.set("X-NRCS-Assistant-Database", db.dbId).send({ question, screen }).expect(200);
			return response.body.data;
		};
		expect(await ask("work-log")).toMatchObject({kind:"guide-results",matches:[{path:"/guide/screen-work-log", text:expect.stringContaining("تقرير إنجازي")}]});
		expect(await ask("users")).toEqual(notFound);
		expect(await ask("settings")).toEqual(notFound);
		expect(await ask("on-air", true)).toEqual(notFound);
		expect(await ask("unknown", true)).toEqual(notFound);
		expect(await ask("users", true)).toMatchObject({matches:[{path:"/help/role-screens"}]});
		expect(await ask("reports", true)).toMatchObject({matches:[{path:"/guide/screen-reports"}]});
		expect(await ask("work-log", false, "دليل إضافة إنجاز")).toMatchObject({matches:[{path:"/guide/screen-work-log"}]});
		const settings = db.getRow("settings", "singleton")!;
		db.writeRow("settings", "singleton", {...settings.d, moduleAccess:{ tasks:{mode:"disabled"} }}, settings.p, null);
		expect(await ask("work-log")).toEqual(notFound);
		expect(await ask("tasks")).toEqual(notFound);
	} finally { await close(); }
});

it("finds the selected help section with a local source and Arabic normalization", async () => {
	const { db, close, ask } = await setup();
	try {
		const revision = db.currentRev();
		expect(ask("دَلِيل  التَّحَقُّق بِخُطْوَتَيْن؟")).toMatchObject({
			kind: "guide-results",
			matches: [
				{
					id: "getting-started",
					path: "/help/getting-started",
					text: expect.stringContaining("التحقق بخطوتين"),
				},
			],
		});
		expect(ask("دليل")).toEqual({ kind: "guide-query-required" });
		expect(ask("كيف أجد الإعدادات العامة؟", "admin")).toMatchObject({
			kind: "guide-results", matches: [{path: "/help/admin"}],
		});
		expect(ask("كيف أجد الإعدادات العامة؟", "reporter")).toEqual(notFound);
		expect(ask("دليل البحث داخل الإعدادات", "admin")).toMatchObject({
			matches: [{path:"/guide/screen-settings", text:expect.stringContaining("ابحث باسم قسم الإعدادات")}],
		});
		expect(ask("دليل البحث داخل الإعدادات", "reporter")).toEqual(notFound);
		expect(ask("دليل تخصيص القائمة المبسطة")).toMatchObject({
			matches:[{ path:"/help/getting-started", text:expect.stringContaining("حفظ الترتيب") }],
		});
		expect(ask("دليل   ؟")).toEqual({ kind: "guide-query-required" });
		expect(ask("دليل زئبقلايمكنانيوجد")).toEqual(notFound);
		expect(ask("مهامي اليوم ودليل الإعدادات")).toEqual({ kind: "unsupported" });
		expect(db.currentRev()).toBe(revision);
	} finally {
		close();
	}
});

it("filters candidates by permission, custom role screen, and module availability before scoring", async () => {
	const { db, close, ask, user } = await setup();
	try {
		expect(ask("دليل كتابة خبر")).toMatchObject({
			kind: "guide-results",
			matches: [{ path: "/help/write-story" }],
		});
		const editor = user("editor");
		db.writeRow(
			"users",
			editor.id,
			{ ...editor.d, customPermissions: ["!news.create"] },
			editor.p,
			null,
		);
		expect(ask("دليل كتابة خبر")).toEqual(notFound);
		db.writeRow("users", editor.id, editor.d, editor.p, null);
		const allowed = buildAuthContext(db, editor.d, "editor");
		const { findUserRole } = await import("../../src/shared/rbac");
		const role = findUserRole(editor.d, allowed.roles)!;
		const settings = db.getRow("settings", "singleton")!;
		db.writeRow("roles", role.id, { ...role, screens: ["tasks"] }, 0, null);
		expect(ask("دليل كتابة خبر")).toEqual(notFound);
		expect(ask("دليل تسليم الوردية")).toEqual(notFound);
		expect(ask("دليل متابعة مهمة")).toMatchObject({
			kind: "guide-results",
			matches: [{ path: "/help/tasks" }],
		});
		db.writeRow(
			"settings",
			"singleton",
			{ ...settings.d, moduleAccess: { tasks: { mode: "disabled" } } },
			settings.p,
			null,
		);
		expect(ask("دليل متابعة مهمة")).toEqual(notFound);
	} finally {
		close();
	}
});

it("never indexes admin or on-air procedures even for an elevated role", async () => {
	const { close, ask, app } = await setup();
	try {
		for (const subject of [
			"استعادة النسخ الاحتياطي",
			"تمرير البروومبتر",
			"تحكم الاستديو",
			"تغيير صلاحيات المدير",
		]) {
			expect(ask("دليل " + subject, "editor")).toEqual(notFound);
			expect(ask("دليل " + subject, "admin")).toEqual(notFound);
		}
		const editor = await loginAgent(app, "editor@akhbar.tv");
		const result = await editor
			.post("/api/v1/workspace-assistant")
			.set("X-NRCS-Client", "web")
			.send({ question: "دليل كتابة خبر" })
			.expect(200)
			.expect("Cache-Control", "no-store");
		expect(result.body.data).toMatchObject({
			kind: "guide-results",
			matches: [{ path: "/help/write-story" }],
		});
	} finally {
		close();
	}
});
