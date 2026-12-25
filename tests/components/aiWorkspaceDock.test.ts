import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
	AiWorkspaceDock,
	type AiWorkspaceDockProps,
	clampLauncherPosition,
	isForkableAiMessage,
} from "../../src/components/aiWorkspace/AiWorkspaceDock";
import {
	draftAfterSave,
	shouldLoadAiThreadDraft,
	withAiProjectScope,
} from "../../src/components/aiWorkspace/useAiWorkspaceThreads";

vi.mock("../../src/services/http", () => ({ apiFetch: vi.fn() }));
const base: AiWorkspaceDockProps = {
	userId: "user-a",
	dbScope: "station-a",
	presentation: "panel",
	onPresentationChange: vi.fn(),
	onHide: vi.fn(),
	onClose: vi.fn(),
	area: "chat",
	onAreaChange: vi.fn(),
	selectedThreadId: null,
	onSelectThread: vi.fn(),
	onDraftChange: vi.fn(),
};

describe("AiWorkspaceDock independent presentation", () => {
	it("does not render anywhere on an on-air/broadcast screen", () => {
		expect(
			renderToStaticMarkup(
				React.createElement(AiWorkspaceDock, {
					...base,
					isBroadcastScreen: true,
				}),
			),
		).toBe("");
	});

	it("stays mounted but renders nothing when the Host hides another workspace scope", () => {
		expect(
			renderToStaticMarkup(
				React.createElement(AiWorkspaceDock, { ...base, isHidden: true }),
			),
		).toBe("");
	});

	it("keeps the launcher available in quick presentation without sending capability", () => {
		const html = renderToStaticMarkup(
			React.createElement(AiWorkspaceDock, { ...base, presentation: "quick" }),
		);
		expect(html).toContain("فتح مساحة الذكاء الاصطناعي");
		expect(html).toContain("مساعد مدار");
		expect(html).toContain("aria-keyshortcuts");
		expect(html).not.toContain("textarea");
	});

	it("renders a bounded-chat presentation while retaining the same conversation controls", () => {
		const html = renderToStaticMarkup(
			React.createElement(AiWorkspaceDock, {
				...base,
				presentation: "compact",
				selectedThreadId: "thread-a",
			}),
		);
		expect(html).toContain("aiw-compact");
		expect(html).toContain('aria-label="محادثة سريعة"');
		expect(html).toContain('aria-label="فتح اللوحة الجانبية"');
		expect(html).toContain('id="aiw-draft"');
	});

	it("renders only available workspaces and does not cover app navigation in panel mode", () => {
		const html = renderToStaticMarkup(
			React.createElement(AiWorkspaceDock, {
				...base,
				availableAreas: ["chat", "programmes"],
			}),
		);
		expect(html).toContain("محادثة عامة");
		expect(html).toContain("استوديو البرامج");
		expect(html).not.toContain("ذاكرتي");
		expect(html).not.toContain("الوكلاء");
		expect(html).not.toContain("aiw-backdrop");
		expect(html).toContain('aria-expanded="false"');
	});

	it("renders a Host-provided project area and its scoped title", () => {
		const html = renderToStaticMarkup(
			React.createElement(AiWorkspaceDock, {
				...base,
				area: "projects",
				projectId: "project-7",
				projectTitle: "مشروع الساحل",
				availableAreas: ["projects"],
				renderArea: () => React.createElement("p", null, "محتوى المشروع"),
			}),
		);
		expect(html).toContain("مشروع الساحل");
		expect(html).toContain("محتوى المشروع");
		expect(html).not.toContain("محادثة عامة");
	});

	it("keeps the modal backdrop and keyboard shortcuts in full presentation", () => {
		const html = renderToStaticMarkup(
			React.createElement(AiWorkspaceDock, { ...base, presentation: "full" }),
		);
		expect(html).toContain("aiw-backdrop");
		expect(html).toContain('role="dialog"');
		expect(html).toContain('aria-modal="true"');
	});

	it("keeps temporary text local and leaves the persistent composer unsaved", () => {
		const html = renderToStaticMarkup(
			React.createElement(AiWorkspaceDock, {
				...base,
				temporary: true,
				composerOptions: React.createElement("div", null, "خيارات الإرسال"),
				generationNotice: "يُرسل إلى القناة المختارة فقط",
			}),
		);
		expect(html).toContain("اكتب رسالة مؤقتة");
		expect(html).toContain("لن تُحفظ في سجل المحادثة");
		expect(html).toContain("خيارات الإرسال");
		expect(html).toContain("يُرسل إلى القناة المختارة فقط");
		expect(html).not.toContain("حفظ المسودة");
		expect(html).not.toMatch(/<textarea[^>]+disabled/);
	});

	it("renders per-reply copy, optional explicit insertion, bidi isolation and short live status", () => {
		const html = renderToStaticMarkup(
			React.createElement(AiWorkspaceDock, {
				...base,
				messages: [
					{
						id: "reply-1",
						role: "assistant",
						text: "رد عربي طويل www.example.test (2026)",
						streaming: true,
					},
				],
				onUseOutput: vi.fn(),
			}),
		);
		expect(html).toContain(
			'<bdi dir="auto">رد عربي طويل www.example.test (2026)</bdi>',
		);
		expect(html).toContain('aria-label="نسخ الرد"');
		expect(html).toContain('aria-label="استخدام الرد في المحرر"');
		expect(html).toContain('aria-live="polite"');
		expect(html).toContain("جارٍ إنشاء الرد.");
		expect(html).toContain('aria-live="off"');
	});

	it("does not show an output insertion control without an explicit Host handler", () => {
		const html = renderToStaticMarkup(
			React.createElement(AiWorkspaceDock, {
				...base,
				messages: [{ id: "reply-2", role: "assistant", text: "رد محفوظ" }],
			}),
		);
		expect(html).toContain('aria-label="نسخ الرد"');
		expect(html).not.toContain("استخدام الرد في المحرر");
	});

	it("offers message branching only for persistent sent user turn inputs", () => {
		const sent = {
			id: "ai-turn-abc123-input",
			role: "user" as const,
			text: "عدّل هذه الرسالة",
		};
		expect(isForkableAiMessage(sent)).toBe(true);
		expect(isForkableAiMessage(sent, true)).toBe(false);
		expect(isForkableAiMessage({ ...sent, id: "draft-input" })).toBe(false);
		expect(isForkableAiMessage({ ...sent, role: "assistant" })).toBe(false);
	});

	it("renders the explicit fork action only for sent user input and hides it in temporary mode", () => {
		const onForkMessage = vi.fn().mockResolvedValue(null);
		const messages = [
			{
				id: "ai-turn-abc123-input",
				role: "user" as const,
				text: "رسالة مرسلة",
			},
		];
		const persistent = renderToStaticMarkup(
			React.createElement(AiWorkspaceDock, {
				...base,
				messages,
				onForkMessage,
			}),
		);
		const temporary = renderToStaticMarkup(
			React.createElement(AiWorkspaceDock, {
				...base,
				messages,
				onForkMessage,
				temporary: true,
			}),
		);
		expect(persistent).toContain('aria-label="تفرّع لتعديل الرسالة"');
		expect(temporary).not.toContain("تفرّع لتعديل الرسالة");
		expect(onForkMessage).not.toHaveBeenCalled();
	});

	it("renders an explicit fork action only when the Host provides the callback", () => {
		const onForkMessage = vi.fn().mockResolvedValue(null);
		const withHandler = renderToStaticMarkup(
			React.createElement(AiWorkspaceDock, {
				...base,
				messages: [
					{ id: "ai-turn-abc123-input", role: "user", text: "رسالة مرسلة" },
				],
				onForkMessage,
			}),
		);
		const withoutHandler = renderToStaticMarkup(
			React.createElement(AiWorkspaceDock, {
				...base,
				messages: [
					{ id: "ai-turn-abc123-input", role: "user", text: "رسالة مرسلة" },
				],
			}),
		);
		expect(withHandler).toContain('aria-label="تفرّع لتعديل الرسالة"');
		expect(withoutHandler).not.toContain("تفرّع لتعديل الرسالة");
		expect(onForkMessage).not.toHaveBeenCalled();
	});

	it("offers a clear entry point without a dead composer before selecting a thread", () => {
		const html = renderToStaticMarkup(React.createElement(AiWorkspaceDock, base));
		expect(html).toContain("بدء محادثة");
		expect(html).not.toContain('id="aiw-draft"');
		expect(html).not.toContain('class="aiw-send"');
	});

	it("renders workspaces and a disabled send affordance until a handler exists", () => {
		const html = renderToStaticMarkup(
			React.createElement(AiWorkspaceDock, { ...base, selectedThreadId: "thread-a" }),
		);
		for (const label of [
			"محادثة عامة",
			"غرفة الأخبار",
			"استوديو البرامج",
			"المشاريع",
			"المعرفة",
			"ذاكرتي",
			"الوكلاء",
		])
			expect(html).toContain(label);
		expect(html).toContain("اكتب رسالتك");
		expect(html).toContain('disabled=""');
		expect(html).toContain("إغلاق مساحة المساعد");
	});

	it("clamps the draggable launcher to the visible viewport", () => {
		expect(clampLauncherPosition(-10, 900, 160, 48, 390, 844)).toEqual({
			x: 0,
			y: 796,
		});
	});

	it("preserves edits typed while a draft save is in flight", () => {
		expect(
			draftAfterSave("newer text", "submitted text", "submitted text"),
		).toEqual({
			text: "newer text",
			dirty: true,
		});
		expect(
			draftAfterSave("submitted text", "submitted text", "submitted text"),
		).toEqual({
			text: "submitted text",
			dirty: false,
		});
	});

	it("retains a hydrated thread draft when presentation collapses and reopens", () => {
		expect(shouldLoadAiThreadDraft("thread-1", "thread-1", true)).toBe(false);
		expect(shouldLoadAiThreadDraft("thread-1", "thread-2", true)).toBe(true);
		expect(shouldLoadAiThreadDraft("thread-1", "thread-1", false)).toBe(true);
	});

	it("adds project ownership scope to each thread resource path", () => {
		expect(
			withAiProjectScope("/api/v1/ai-workspace/threads", "coast one"),
		).toBe("/api/v1/ai-workspace/threads?project=coast%20one");
		expect(withAiProjectScope("/api/v1/ai-workspace/threads?q=بحث", "p2")).toBe(
			"/api/v1/ai-workspace/threads?q=بحث&project=p2",
		);
		expect(withAiProjectScope("/api/v1/ai-workspace/threads", undefined)).toBe(
			"/api/v1/ai-workspace/threads",
		);
	});
});

describe("verified reference formatting", () => {
  const text = "# خطة اليوم\r\n\r\nمعلومة 🌍 موثّقة. ثم https://unverified.example\r\n\r\n| البند | Status |\r\n| --- | --- |\r\n| خبر | Ready |\r\n\r\n```js\r\nconst x = '<img src=evil>';\r\n```";
  const sources = [
    { title: "مرجع أول", url: "https://news.example/story", start: text.indexOf("معلومة"), end: text.indexOf(" ثم") },
    { title: "مرجع ثان", url: "https://data.example/story", start: text.indexOf("| خبر"), end: text.indexOf("| Ready") + "| Ready".length },
  ];
  const reply = (formattedAnswers: boolean, citations = sources) =>
    renderToStaticMarkup(React.createElement(AiWorkspaceDock, {
      ...base, formattedAnswers, selectedThreadId: "thread-a",
      messages: [{ id: "reply", role: "assistant", text, webResult: { searched: true, citations } }],
    }));

  it("formats cited answers while keeping only verified links and literal code", () => {
    const html = reply(true);
    expect(html).toContain('<h2 dir="auto">خطة اليوم</h2>');
    expect(html).toContain('<table');
    expect(html).toContain('Ready</td>');
    expect(html).toContain('نسخ الكود');
    expect(html).toContain('&lt;img src=evil&gt;');
    expect(html).not.toMatch(/<img[ >]/);
    expect(html.match(/<a[ >]/g)).toHaveLength(2);
    expect(html).toContain('href="https://news.example/story"');
    expect(html).toContain('href="https://data.example/story"');
    expect(html).toContain('rel="noreferrer noopener"');
    expect(html).not.toContain('href="https://unverified.example"');
    expect(html).toContain('تحقق من المصادر');
    expect(html.indexOf('href="https://news.example/story"')).toBeLessThan(html.indexOf('ثم https://unverified.example'));
  });

  it("keeps plain text and verified links when formatting is prohibited", () => {
    const html = reply(false);
    expect(html).toContain('# خطة اليوم');
    expect(html).not.toContain('<table');
    expect(html).not.toContain('نسخ الكود');
    expect(html.match(/<a[ >]/g)).toHaveLength(2);
  });

  it("rejects hostile URL metadata without losing legitimate formatting", () => {
    const html = reply(true, [{ ...sources[0], url: 'https://news.example/?token=secret' }]);
    expect(html).toContain('<h2 dir="auto">خطة اليوم</h2>');
    expect(html).not.toMatch(/<a[ >]/);
    expect(html).toContain('تعذّر التحقق من مصادر الويب.');
  });
});
