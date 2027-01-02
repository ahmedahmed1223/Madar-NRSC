import { createPortal } from "react-dom";
import { localReportRequest } from "../../shared/assistantReportQuery";
import { localGuideRequest } from "../../shared/assistantGuideIntent";
import {
	Archive,
	ArrowDownToLine,
	BookOpenCheck,
	Bot,
	Brain,
	ChevronDown,
	ChevronUp,
	ClipboardCheck,
	Copy,
	Eraser,
	FolderOpen,
	GitBranch,
	Globe,
	Maximize2,
	MessageSquare,
	MessageSquarePlus,
	Minimize2,
	Newspaper,
	PanelRightClose,
	Pencil,
	Radio,
	RotateCcw,
	Save,
	Search,
	Send,
	X,
} from "lucide-react";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { copyTextToClipboard } from "../../services/clipboard";
import { notify } from "../../services/notify";
import { QuickSuggestions } from "./QuickSuggestions";
import { SlashCommands } from "./SlashCommands";
import { NextStep } from "./NextStep";
import { ClaimReview } from "./ClaimReview";
import { AiFormattedAnswer } from "./AiFormattedAnswer";
import { aiWorkspaceDefaultThreadTitle, isDefaultWorkspaceThreadTitle, type AiWorkspaceThread } from "../../shared/aiWorkspace";
import { workspaceWebResultSchema, type WorkspaceWebResult } from "../../shared/aiWorkspaceGeneration";
import { useAiWorkspaceThreads } from "./useAiWorkspaceThreads";
import { useLauncherClearance } from "./useLauncherClearance";
import { AiOversight } from "./AiOversight";
import { AiWorkspaceVoice } from "./AiWorkspaceVoice";
import { AiSpeechReview } from "./AiSpeechReview";
import { WorkspaceTemplates } from "./WorkspaceTemplates";
import { checkEditorialStyleCompliance } from "../../shared/editorialStyleCheck";
import type { StylebookRules } from "../../shared/editorialStylebook";
import { trapTab } from "../../shared/focus";
import { useUiStyle } from "../../hooks/useUiStyle";
import { otherWorkspaceDocks, placeWorkspaceDock, workspaceFloatingArea } from "../layout/workspaceFloatingGeometry";
import "./AiWorkspaceDock.css";

export type AiWorkspacePresentation = "quick" | "compact" | "panel" | "full";
import { webOrigins } from '../../shared/verificationLabels';

export type AiWorkspaceArea =
	| "chat"
	| "newsroom"
	| "programmes"
	| "projects"
	| "knowledge"
	| "memory"
	| "reviews"
	| "agents";
export interface AiWorkspaceMessage {
	id: string;
	role: "user" | "assistant";
	text: string;
	createdAt?: string;
	streaming?: boolean;
	interrupted?: boolean;
	model?: string;
	instructions?: string[];
	webResult?: WorkspaceWebResult;
}

function Answer({ text, result, formatted }: { text: string; result?: WorkspaceWebResult; formatted: boolean }) {
	const content = formatted ? <AiFormattedAnswer text={text} /> : <p><bdi dir="auto">{text}</bdi></p>;
	if (!result) return content;
	// Revalidate stored replies too. Neither prose nor Markdown creates a link.
	const checked = workspaceWebResultSchema.safeParse(result);
	const citations = checked.success ? checked.data.citations
		.filter(item => item.end <= text.length && !/[\uDC00-\uDFFF]/.test(text.charAt(item.end)))
		.sort((a, b) => a.end - b.end) : [];
	let offset = 0;
	const { origins, repeatedTitles } = webOrigins(citations);
	const references = citations.map(({ title, url, end }, index) => {
		const host = new URL(url).hostname;
		return { end, badge: <a
			key={index}
			className="mx-1 inline-block max-w-full rounded border border-blue-300 bg-blue-50 px-1.5 text-xs font-semibold leading-6 text-blue-900 underline"
			href={url} target="_blank" rel="noreferrer noopener" title={title}
			aria-label={`المصدر ${index + 1}، ${title}، ${host}`}>
			<bdi dir="ltr">{index + 1} · {host}</bdi>
		</a> };
	});
	const parts = !formatted ? references.map(({ end, badge }, index) => {
		const excerpt = text.slice(offset, end);
		offset = end;
		return <React.Fragment key={index}>{excerpt}{badge}</React.Fragment>;
	}) : [];
	return <>
		{formatted ? <AiFormattedAnswer text={text} references={references} />
			: citations.length > 0 ? <p><bdi dir="auto">{parts}{text.slice(offset)}</bdi></p> : content}
		{origins.size > 0 && <details className="mt-1 text-xs">
			<summary className="cursor-pointer py-2">تحقق من المصادر · {origins.size} روابط فريدة من {citations.length} إحالات</summary>
			<ul>{Array.from(origins, ([url, source]) => <li key={url}>
				<bdi dir="ltr">{source.host}</bdi> · {source.count} إحالات
			</li>)}</ul>
			{repeatedTitles > 0 && <p>عناوين متطابقة عبر روابط مختلفة ({repeatedTitles}). افحص أصل الخبر قبل اعتمادها كشهادات مستقلة.</p>}
			<p>تاريخ النشر غير مؤكّد. راجع صفحة المصدر وتحقق من أصل الخبر، فقد تنقل مواقع متعددة البيان نفسه.</p>
		</details>}
		{!citations.length && <small className="block text-slate-700">
			{!checked.success ? "تعذّر التحقق من مصادر الويب." : checked.data.searched
				? "استُخدم بحث الويب دون روابط مصادر قابلة للعرض." : "لم يستخدم النموذج بحث الويب لهذا الرد."}
		</small>}
	</>;
}
export function isForkableAiMessage(
	message: AiWorkspaceMessage,
	temporary = false,
) {
	return (
		!temporary &&
		message.role === "user" &&
		/^ai-turn-.+-input$/.test(message.id)
	);
}
export interface AiWorkspaceDockProps {
	userId: string;
	dbScope: string;
	presentation: AiWorkspacePresentation;
	onPresentationChange: (value: AiWorkspacePresentation) => void;
	onHide: () => void;
	onClose: () => void;
	isBroadcastScreen?: boolean;
	isHidden?: boolean;
	availableAreas?: AiWorkspaceArea[];
	preferenceScope?: string;
	projectId?: string;
	projectTitle?: string;
	context?: { label: string; action?: { label: string; open: () => void }; starter?: string };
	area: AiWorkspaceArea;
	onAreaChange: (area: AiWorkspaceArea) => void;
	selectedThreadId?: string | null;
	onSelectThread: (thread: AiWorkspaceThread | null) => void;
	messages?: AiWorkspaceMessage[];
	renderArea?: (area: AiWorkspaceArea) => React.ReactNode;
	historyError?: string | null;
	onRetryHistory?: () => void;
	freeMode?: boolean;
	suggestionDomain?: "news" | "programmes";
	proactive?: { screen: string; sources: number };
	contextStrip?: React.ReactNode;
	startPanel?: React.ReactNode;
	composerOptions?: React.ReactNode;
	localVoice?: boolean;
	browserSpeech?: boolean;
	cloudSpeech?: boolean;
	onVoiceAttempt?: () => void;
	generationNotice?: string;
	modelHint?: React.ReactNode;
	temporary?: boolean;
	allowRegeneration?: boolean;
	formattedAnswers?: boolean;
	onDraftChange?: (draft: string) => void;
	onDirtyChange?: (dirty: boolean) => void;
	onSend?: (draft: string, regenerateFrom?: string) => void | Promise<boolean>;
	onWebSearch?: (draft: string) => Promise<boolean>;
	onStop?: () => void;
	onUseOutput?: (text: string) => void | Promise<void>;
	onForkMessage?: (
		message: AiWorkspaceMessage,
	) => Promise<AiWorkspaceThread | null>;
	forking?: boolean;
	sending?: boolean;
	stylebook?: StylebookRules;
	quickChecks?: React.ReactNode;
	report?: React.ReactNode;
	onReport?: (question: string) => Promise<boolean>;
	bridgePrompt?: { id: string; text: string } | null;
	onBridgePromptApplied?: () => void;
}
const areas: { id: AiWorkspaceArea; label: string }[] = [
	{ id: "chat", label: "محادثة عامة" },
	{ id: "newsroom", label: "غرفة الأخبار" },
	{ id: "programmes", label: "استوديو البرامج" },
	{ id: "reviews", label: "المراجعات" },
	{ id: "projects", label: "المشاريع" },
	{ id: "knowledge", label: "المعرفة" },
	{ id: "memory", label: "ذاكرتي" },
	{ id: "agents", label: "الوكلاء" },
];
const areaIcons = {
	chat: MessageSquare, newsroom: Newspaper, programmes: Radio, reviews: ClipboardCheck,
	projects: FolderOpen, knowledge: BookOpenCheck, memory: Brain, agents: Bot,
} satisfies Record<AiWorkspaceArea, typeof MessageSquare>;
const areaTitle = (area: AiWorkspaceArea) =>
	areas.find((item) => item.id === area)?.label ?? "محادثة عامة";
const widthKey = (userId: string, dbScope: string) =>
	`madar-ai-workspace:width:${encodeURIComponent(userId)}:${encodeURIComponent(dbScope)}`;
const launcherPositionKey = (userId: string, dbScope: string) =>
	`madar-ai-workspace:launcher:${encodeURIComponent(userId)}:${encodeURIComponent(dbScope)}`;

function launcherAreaWidth() {
	const rail = document.getElementById("workspace-navigation");
	const bounds = rail?.getBoundingClientRect();
	return bounds && !rail?.inert && bounds.left > 0 && bounds.left < window.innerWidth
		? bounds.left - 8
		: window.innerWidth;
}

export function clampLauncherPosition(
	x: number,
	y: number,
	width: number,
	height: number,
	viewportWidth: number,
	viewportHeight: number,
	bottomInset = 0,
) {
	const safeBottom = Math.max(0, bottomInset);
	return {
		x: Math.min(Math.max(0, x), Math.max(0, viewportWidth - width)),
		y: Math.min(Math.max(0, y), Math.max(0, viewportHeight - height - safeBottom)),
	};
}

function launcherBottomInset() {
	if (typeof window === "undefined" || typeof document === "undefined") return 0;
	const isMidone = document.documentElement.dataset.uiStyle === "midone";
	return isMidone && window.innerWidth < 768 ? 72 : 0;
}

export const AiWorkspaceDock: React.FC<AiWorkspaceDockProps> = (props) => {
	const {
		userId,
		dbScope,
		preferenceScope,
		projectId,
		projectTitle,
		context,
		presentation,
		onPresentationChange,
		onHide,
		onClose,
		isBroadcastScreen,
		isHidden,
		availableAreas,
		area,
		onAreaChange,
		selectedThreadId,
		onSelectThread,
		messages = [],
		renderArea,
		historyError,
		onRetryHistory,
		composerOptions,
		freeMode,
		suggestionDomain,
		proactive,
		contextStrip,
		startPanel,
		localVoice,
		browserSpeech,
		cloudSpeech,
		onVoiceAttempt,
		generationNotice,
		modelHint,
		temporary = false,
		allowRegeneration = true,
		formattedAnswers = true,
		onDraftChange,
		onDirtyChange,
		onSend,
		onWebSearch,
		onStop,
		onUseOutput,
		onForkMessage,
		forking = false,
		sending = false,
		stylebook,
		quickChecks,
		report,
		onReport,
		bridgePrompt,
		onBridgePromptApplied,
	} = props;
	const { isMidone } = useUiStyle();
	const hasStyleRules = useMemo(() => !!stylebook && Object.values(stylebook).some(v => Array.isArray(v) ? v.length > 0 : v === true), [stylebook]);
	const preferenceStorageScope = preferenceScope ?? dbScope;
	const list = useAiWorkspaceThreads(
		userId,
		dbScope,
		!temporary && !isBroadcastScreen && !isHidden && presentation !== "quick",
		projectId,
	);
	const visibleAreas = useMemo(
		() =>
			availableAreas
				? areas.filter((item) => availableAreas.includes(item.id))
				: areas,
		[availableAreas],
	);
	const activeAreaTitle =
		visibleAreas.find((item) => item.id === area)?.label ??
		(availableAreas ? "مساحة عمل" : areaTitle(area));
	const areaAvailable = visibleAreas.some((item) => item.id === area);
	const [width, setWidth] = useState(420);
	const [launcherPosition, setLauncherPosition] = useState<{
		x: number;
		y: number;
	} | null>(null);
	const [launcherAnnouncement, setLauncherAnnouncement] = useState("");
	const [draggingLauncher, setDraggingLauncher] = useState(false);
	const [mobileHistoryOpen, setMobileHistoryOpen] = useState(false);
	const [reviewing, setReviewing] = useState(false);
	const canReview = !!list.canReview && !temporary && !projectId && !isHidden && presentation !== "quick" && area === "chat";
	useEffect(() => { setReviewing(false); }, [userId, dbScope, canReview]);
	const [isMobileViewport, setIsMobileViewport] = useState(false);
	const [ephemeralDraft, setEphemeralDraft] = useState("");
	useEffect(() => {
		if (!temporary) setEphemeralDraft("");
	}, [temporary]);
	const [copyAnnouncement, setCopyAnnouncement] = useState("");
	const [voiceOpen, setVoiceOpen] = useState(false);
	const [composerToolsChoice, setComposerToolsChoice] = useState<boolean>();
	const composerToolsId = React.useId();
	useEffect(() => { setComposerToolsChoice(undefined); }, [userId, dbScope, selectedThreadId, temporary, projectId]);
	const launcherRef = useRef<HTMLButtonElement>(null);
	const copySequence = useRef(0);
	const dockRef = useRef<HTMLElement>(null);
	const closeButtonRef = useRef<HTMLButtonElement>(null);
	// When the on-screen keyboard reduces visible space, keep a focused
	// composer reachable above its sticky send controls without stealing focus.
	useEffect(() => {
		if (presentation === "quick" || isHidden) return;
		let frame = 0;
		const keepComposerVisible = () => {
			if ((window.visualViewport?.height ?? window.innerHeight) > 540) return;
			window.cancelAnimationFrame(frame);
			frame = window.requestAnimationFrame(() => {
				const input = dockRef.current?.querySelector<HTMLTextAreaElement>("#aiw-draft");
				if (input && document.activeElement === input) input.scrollIntoView({ block: "nearest", inline: "nearest" });
			});
		};
		window.addEventListener("resize", keepComposerVisible);
		window.visualViewport?.addEventListener("resize", keepComposerVisible);
		return () => {
			window.cancelAnimationFrame(frame);
			window.removeEventListener("resize", keepComposerVisible);
			window.visualViewport?.removeEventListener("resize", keepComposerVisible);
		};
	}, [presentation, isHidden]);

	const previousPresentation = useRef(presentation);
	const dragRef = useRef<{
		pointerId: number;
		startX: number;
		startY: number;
		x: number;
		y: number;
		moved: boolean;
	} | null>(null);
	const suppressLauncherClick = useRef(false);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [rename, setRename] = useState("");
	const [pendingSelection, setPendingSelection] = useState<
		AiWorkspaceThread | null | undefined
	>(undefined);
	const [pendingFork, setPendingFork] = useState<AiWorkspaceMessage | null>(
		null,
	);
	const canFork = !!onForkMessage;
	useEffect(() => {
		if (!canFork) setPendingFork(null);
	}, [canFork]);
	const selected =
		list.threads.find((thread) => thread.id === selectedThreadId) ?? null;
	const title = temporary ? "محادثة مؤقتة" : selected?.title ?? aiWorkspaceDefaultThreadTitle;
	const awaitingTitle = useRef<string | null>(null);
	useEffect(() => {
		if (sending) {
			awaitingTitle.current = !temporary && selected && isDefaultWorkspaceThreadTitle(selected.title) ? selected.id : null;
			return;
		}
		const sent = awaitingTitle.current;
		awaitingTitle.current = null;
		if (sent && sent === selectedThreadId && !temporary) void list.refresh();
	}, [sending, selected, selectedThreadId, temporary, list.refresh]);
	const composerDraft = temporary ? ephemeralDraft : list.draft;
	const lastReply = [...messages].reverse().find(message => message.role === 'assistant' && !message.streaming);
	// Proactive editorial modes intentionally expose local next steps while drafting.
	// Keep them available until the editor explicitly collapses the tools.
	const composerToolsExpanded = composerToolsChoice ?? (
		Boolean(proactive) || (!isMobileViewport && !lastReply && !composerDraft.trim() && !sending)
	);
	const isModalDialog = presentation === "full" || (isMobileViewport && presentation !== "quick");
	const canDraft = areaAvailable && (temporary || Boolean(
		selected && list.draftThreadId === selected.id && !list.draftLoading && !list.draftFailed && selected.state !== 'archived',
	));
	const changeComposerDraft = (text: string) => {
		if (temporary) setEphemeralDraft(text);
		else list.setDraft(text);
		if (!temporary) onDraftChange?.(text);
	};
	const workspaceTitle = projectTitle || (freeMode && area === "chat" ? "محادثة حرّة" : activeAreaTitle);
	const saveLabel = list.draftSaving ? "جارٍ الحفظ…" : "حفظ المسودة";
	const saveDraftButton = !temporary && list.draftDirty && !list.incoming && (
		<button className="aiw-save-draft" type="button" aria-label={saveLabel} title={saveLabel}
			onClick={() => void list.saveDraft()} disabled={list.draftSaving || list.draftLoading}>
			{isMobileViewport ? <Save size={18} aria-hidden /> : saveLabel}
		</button>
	);
	const pendingPrompt = useRef<{ id: string; text: string } | null>(null);
	const starting = useRef(false);
	const start = async (text = "") => {
		if (starting.current || list.loading || sending) return;
		if (canDraft) {
			if (composerDraft.trim()) return;
			changeComposerDraft(text);
			dockRef.current?.querySelector<HTMLTextAreaElement>("#aiw-draft")?.focus();
			return;
		}
		if (selectedThreadId || list.draftDirty || temporary) return;
		starting.current = true;
		try {
			const thread = await list.create(aiWorkspaceDefaultThreadTitle);
			if (thread) {
				pendingPrompt.current = { id: thread.id, text };
				chooseThread(thread);
			}
		} finally { starting.current = false; }
	};
	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const media = window.matchMedia("(max-width: 760px)");
		const syncViewport = () => setIsMobileViewport(media.matches);
		syncViewport();
		media.addEventListener("change", syncViewport);
		return () => media.removeEventListener("change", syncViewport);
	}, []);
	useEffect(() => {
		const pending = pendingPrompt.current;
		if (!pending || !canDraft || temporary || pending.id !== selectedThreadId) return;
		pendingPrompt.current = null;
		if (!composerDraft && pending.text) list.setDraft(pending.text);
		dockRef.current?.querySelector<HTMLTextAreaElement>("#aiw-draft")?.focus();
	}, [canDraft, temporary, selectedThreadId, composerDraft, list.setDraft]);
	const handledBridgeId = useRef<string | null>(null);
	useEffect(() => {
		if (!bridgePrompt || handledBridgeId.current === bridgePrompt.id) return;
		if (sending || list.loading) return;
		handledBridgeId.current = bridgePrompt.id;
		if (canDraft) {
			const next = (composerDraft ? composerDraft + "\n" : "") + bridgePrompt.text;
			changeComposerDraft(next.slice(0, 12_000));
			dockRef.current?.querySelector<HTMLTextAreaElement>("#aiw-draft")?.focus();
			onBridgePromptApplied?.();
		} else if (!selectedThreadId && !list.draftDirty && !temporary) {
			void start(bridgePrompt.text).then(() => onBridgePromptApplied?.());
		}
	}, [bridgePrompt, sending, list.loading, canDraft, composerDraft, selectedThreadId, list.draftDirty, temporary, onBridgePromptApplied]);
	useEffect(() => {
		const previous = previousPresentation.current;
		previousPresentation.current = presentation;
		if (isBroadcastScreen || isHidden) return;
		if (presentation !== "quick") {
			closeButtonRef.current?.focus({ preventScroll: true });
			if (previous === "quick" && !temporary && selectedThreadId) {
				void list.checkDraft();
			}
		} else if (previous !== "quick") {
			launcherRef.current?.focus({ preventScroll: true });
		}
	}, [presentation, isBroadcastScreen, isHidden, temporary, selectedThreadId, list.checkDraft]);
	useEffect(() => {
		try {
			const saved = JSON.parse(
				localStorage.getItem(
					launcherPositionKey(userId, preferenceStorageScope),
				) || "null",
			);
			// A smaller screen should clamp a custom position, not discard it.
			setLauncherPosition(Number.isFinite(saved?.x) && Number.isFinite(saved?.y)
				? { x: saved.x, y: saved.y } : null);
		} catch {
			setLauncherPosition(null);
		}
	}, [userId, preferenceStorageScope]);
	const [launcherSlot, setLauncherSlot] = useState<HTMLElement | null>(() =>
		typeof document === "undefined"
			? null
			: document.getElementById("workspace-ai-entry"),
	);
	useLayoutEffect(() => {
		if (typeof document === "undefined" || isBroadcastScreen || isHidden || presentation !== "quick") return;
		const scroll = document.querySelector(".app-scroll");
		let header: Element | null = null;
		const resolveSlot = () => {
			const next = document.getElementById("workspace-ai-entry");
			setLauncherSlot((prev) => (prev === next ? prev : next));
		};
		resolveSlot();
		if (!scroll || typeof MutationObserver === "undefined") return;
		// Observe direct shell children for header replacement, and only the
		// header subtree for its slot. Live workspace DOM updates are unrelated.
		const observer = new MutationObserver(() => {
			const nextHeader = scroll.querySelector(".workspace-topbar");
			if (nextHeader !== header) observeHeader();
			resolveSlot();
		});
		const observeHeader = () => {
			observer.disconnect();
			header = scroll.querySelector(".workspace-topbar");
			observer.observe(scroll, { childList: true });
			if (header) observer.observe(header, { childList: true, subtree: true });
		};
		observeHeader();
		return () => observer.disconnect();
	}, [isBroadcastScreen, isHidden, presentation]);
	// A custom position may not cover the fixed workspace toolbar, bottom navigation or notes dock.
	const constrainLauncher = (x: number, y: number, width: number, height: number) =>
		isMidone ? placeWorkspaceDock({ x, y, width, height }, workspaceFloatingArea(), otherWorkspaceDocks('assistant'))
			: clampLauncherPosition(x, y, width, height, launcherAreaWidth(), window.innerHeight, launcherBottomInset());
	const positionedLauncher = Boolean(launcherPosition);
	useEffect(() => {
		const button = launcherRef.current;
		if (!button || !positionedLauncher || isHidden || isBroadcastScreen || presentation !== "quick") return;
		// The screen may have rotated while the launcher was unmounted, or a
		// drawer may have hidden it. Measure its actual mobile/desktop size.
		const keepOnScreen = () => {
			const rect = button.getBoundingClientRect();
			if (!rect.width || !rect.height) return;
			setLauncherPosition((current) => {
				if (!current) return current;
				const next = constrainLauncher(current.x, current.y, rect.width, rect.height);
				return current.x === next.x && current.y === next.y ? current : next;
			});
		};
		keepOnScreen();
		const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(keepOnScreen) : null;
		observer?.observe(button);
		const rail = document.getElementById("workspace-navigation");
		if (rail) observer?.observe(rail);
		if (isMidone) for (const node of document.querySelectorAll(".workspace-topbar, .workspace-mobile-nav, .app-scroll")) observer?.observe(node);
		window.addEventListener("resize", keepOnScreen);
		return () => {
			observer?.disconnect();
			window.removeEventListener("resize", keepOnScreen);
		};
	}, [positionedLauncher, presentation, isHidden, isBroadcastScreen, isMidone]);
	const saveLauncherPosition = (next: { x: number; y: number }) => {
		setLauncherPosition(next);
		try {
			localStorage.setItem(
				launcherPositionKey(userId, preferenceStorageScope),
				JSON.stringify(next),
			);
		} catch {
			/* position preference is optional */
		}
	};
	const resetLauncherPosition = () => {
		setLauncherPosition(null);
		try {
			localStorage.removeItem(
				launcherPositionKey(userId, preferenceStorageScope),
			);
		} catch {
			/* The header position still applies for this session. */
		}
		setLauncherAnnouncement("عاد زر مساعد مدار إلى شريط الأدوات.");
	};
	const moveLauncher = (x: number, y: number, announce = false) => {
		const rect = launcherRef.current?.getBoundingClientRect();
		const next = constrainLauncher(
			x,
			y,
			rect?.width ?? 168,
			rect?.height ?? 52,
		);
		saveLauncherPosition(next);
		if (announce)
			setLauncherAnnouncement(
				`تم نقل زر مساعد مدار إلى ${Math.round(next.x)} أفقيًا و${Math.round(next.y)} عموديًا.`,
			);
	};
	const handleLauncherPointerDown = (
		event: React.PointerEvent<HTMLButtonElement>,
	) => {
		if (!event.isPrimary || event.button !== 0) return;
		const rect = event.currentTarget.getBoundingClientRect();
		dragRef.current = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			x: rect.left,
			y: rect.top,
			moved: false,
		};
		event.currentTarget.setPointerCapture(event.pointerId);
	};
	const handleLauncherPointerMove = (
		event: React.PointerEvent<HTMLButtonElement>,
	) => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		const dx = event.clientX - drag.startX;
		const dy = event.clientY - drag.startY;
		if (!drag.moved && Math.hypot(dx, dy) < (isMidone ? 10 : 5)) return;
		if (!drag.moved) setDraggingLauncher(true);
		drag.moved = true;
		const next = constrainLauncher(
			drag.x + dx,
			drag.y + dy,
			event.currentTarget.offsetWidth,
			event.currentTarget.offsetHeight,
		);
		setLauncherPosition(next);
	};
	const finishLauncherDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		if (drag.moved) {
			setDraggingLauncher(false);
			const rect = event.currentTarget.getBoundingClientRect();
			const next = constrainLauncher(
				drag.x + event.clientX - drag.startX,
				drag.y + event.clientY - drag.startY,
				rect.width,
				rect.height,
			);
			saveLauncherPosition(next);
			suppressLauncherClick.current = true;
			window.setTimeout(() => {
				suppressLauncherClick.current = false;
			}, 250);
		}
		dragRef.current = null;
	};
	const handleLauncherKeyDown = (
		event: React.KeyboardEvent<HTMLButtonElement>,
	) => {
		if (event.altKey && event.key === "Home") {
			event.preventDefault();
			resetLauncherPosition();
			return;
		}
		if (
			!event.altKey ||
			!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)
		)
			return;
		event.preventDefault();
		const rect = launcherRef.current?.getBoundingClientRect();
		const header = launcherRef.current?.closest(".workspace-topbar");
		const current = launcherPosition ?? (header ? {
			x: 16,
			y: Math.max(header.getBoundingClientRect().bottom + 8, window.innerHeight - 156),
		} : {
			x: rect?.left ?? 16,
			y: rect?.top ?? Math.max(16, window.innerHeight - 72),
		});
		const delta = event.shiftKey ? 48 : 16;
		moveLauncher(
			current.x +
				(event.key === "ArrowRight"
					? delta
					: event.key === "ArrowLeft"
						? -delta
						: 0),
			current.y +
				(event.key === "ArrowDown"
					? delta
					: event.key === "ArrowUp"
						? -delta
						: 0),
			true,
		);
	};
	const handleDockKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
		if (event.defaultPrevented) return;
		if (event.key === "Escape") {
			event.preventDefault();
			onHide();
			return;
		}
		if (isModalDialog && event.key === "Tab" && dockRef.current) {
			trapTab(event.nativeEvent, dockRef.current);
		}
	};
	useEffect(() => {
		if (!isModalDialog || isHidden || isBroadcastScreen) return;
		// Changing the evidence scope removes the focused ranking control.
		// Restore keyboard access if the browser returned focus to the body.
		const recoverFocus = (event: KeyboardEvent) => {
			const dock = dockRef.current;
			if (!dock || event.defaultPrevented || event.target !== document.body) return;
			if (document.querySelector('[aria-modal="true"]:not(.aiw-dock):not([hidden])')) return;
			if (event.key === "Escape") {
				event.preventDefault();
				onHide();
			} else if (event.key === "Tab") {
				event.preventDefault();
				closeButtonRef.current?.focus({ preventScroll: true });
			}
		};
		document.addEventListener("keydown", recoverFocus);
		return () => document.removeEventListener("keydown", recoverFocus);
	}, [isModalDialog, isHidden, isBroadcastScreen, onHide]);
	useEffect(() => {
		if (temporary) return;
		void list.loadDraft(selectedThreadId || null);
	}, [selectedThreadId, list.loadDraft, userId, dbScope, projectId, temporary]);
	useEffect(() => {
		if (temporary || sending || presentation === "quick" || isHidden || isBroadcastScreen) return;
		const sync = () => {
			if (document.visibilityState === "hidden") return;
			void list.refresh();
			void list.checkDraft();
			if (selectedThreadId) props.onRetryHistory?.();
		};
		window.addEventListener("online", sync);
		window.addEventListener("focus", sync);
		return () => {
			window.removeEventListener("online", sync);
			window.removeEventListener("focus", sync);
		};
	}, [temporary, sending, presentation, isHidden, isBroadcastScreen, selectedThreadId, list.checkDraft, list.refresh, props.onRetryHistory]);
	useEffect(() => {
		onDirtyChange?.(list.draftDirty);
	}, [list.draftDirty, onDirtyChange]);
	useEffect(() => {
		try {
			const saved = Number(
				localStorage.getItem(widthKey(userId, preferenceStorageScope)),
			);
			if (saved >= 340 && saved <= 680) setWidth(saved);
		} catch {
			/* local preference is optional */
		}
	}, [userId, preferenceStorageScope]);
	const changeWidth = (value: number) => {
		const next = Math.min(680, Math.max(340, value));
		setWidth(next);
		try {
			localStorage.setItem(
				widthKey(userId, preferenceStorageScope),
				String(next),
			);
		} catch {
			/* local preference is optional */
		}
	};
	const chooseThread = (thread: AiWorkspaceThread | null) => {
		if (isMobileViewport || (typeof window !== "undefined" && (dockRef.current?.clientWidth ?? window.innerWidth) <= 560)) {
			setMobileHistoryOpen(false);
		}
		setPendingFork(null);
		if (thread?.id === selectedThreadId) return;
		if (list.draftDirty) {
			setPendingSelection(thread);
			return;
		}
		onSelectThread(thread);
	};
	const createConversation = async () => {
		if (starting.current || list.loading || sending) return;
		starting.current = true;
		try {
			const thread = await list.create(aiWorkspaceDefaultThreadTitle);
			if (thread) {
				pendingPrompt.current = { id: thread.id, text: "" };
				chooseThread(thread);
			}
		} finally {
			starting.current = false;
		}
	};
	const openPending = async (save: boolean) => {
		if (pendingSelection === undefined) return;
		if (save && !(await list.saveDraft())) return;
		const next = pendingSelection;
		if (!save) {
			if (temporary) list.discardDraft();
			else await list.loadDraft(next?.id || null, { discard: true });
		}
		setPendingSelection(undefined);
		onSelectThread(next);
	};
	const performFork = async (message: AiWorkspaceMessage) => {
		if (!onForkMessage || forking) return;
		try {
			const thread = await onForkMessage(message);
			if (!thread) return;
			const refreshed = await list.refresh({ state: "active", query: "" });
			list.setState("active");
			list.setQuery("");
			if (!refreshed.some((row) => row.id === thread.id)) {
				notify({
					type: "warning",
					message: "أُنشئ الفرع، لكن تعذّر تحديث قائمة المحادثات. أعد تحميلها.",
				});
				return;
			}
			chooseThread(thread);
		} catch {
			notify({
				type: "error",
				message: "تعذّر إنشاء فرع من الرسالة. أعد المحاولة.",
			});
		}
	};
	const requestFork = (message: AiWorkspaceMessage) => {
		if (!onForkMessage || forking || !isForkableAiMessage(message, temporary))
			return;
		setPendingSelection(undefined);
		if (list.draftDirty) setPendingFork(message);
		else void performFork(message);
	};
	const continueFork = async (save: boolean) => {
		if (!pendingFork) return;
		if (save && !(await list.saveDraft())) return;
		if (!save) {
			if (temporary) list.discardDraft();
			else await list.loadDraft(selectedThreadId || null, { discard: true });
		}
		const message = pendingFork;
		setPendingFork(null);
		await performFork(message);
	};
	const orderedMessages = useMemo(() => messages, [messages]);
	const messagePane = useRef<HTMLDivElement>(null);
	const followLatest = useRef(true);
	const inputRevision = useRef(0);
	useEffect(() => {
		followLatest.current = true;
		inputRevision.current++;
	}, [selectedThreadId, temporary]);
	const tail = orderedMessages.at(-1);
	useEffect(() => {
		const pane = messagePane.current;
		if (pane && followLatest.current) pane.scrollTop = pane.scrollHeight;
	}, [tail?.id, tail?.text, tail?.streaming, selectedThreadId, temporary, mobileHistoryOpen, presentation]);
	const localGuide = localGuideRequest(composerDraft);
	const localReport = onReport && (localGuide || localReportRequest(composerDraft)) ? onReport : undefined;
	const localLabel = localGuide ? "إرسال إلى دليل مدار" : "إرسال للاستعلام في مدار";
	const submit = (send = localReport ?? onSend) => {
		if (!canDraft || !send || !composerDraft.trim() || sending || (!temporary && list.incoming)) return;
		const beforeSend = inputRevision.current;
		followLatest.current = true;
		void Promise.resolve(send(composerDraft)).then(completed => {
			if (!completed || beforeSend !== inputRevision.current) return;
			if (temporary) setEphemeralDraft(value => value === composerDraft ? "" : value);
			else if (list.clearSentInput(selectedThreadId ?? null, composerDraft)) onDraftChange?.("");
		});
	};
	const copyOutput = async (text: string, trigger: HTMLButtonElement) => {
		const copied = await copyTextToClipboard(text, trigger);
		const sequence = copySequence.current++;
		const announcement = copied
			? sequence % 2
				? "تم نسخ الرد إلى الحافظة."
				: "نُسخ الرد إلى الحافظة."
			: sequence % 2
				? "لم ينجح النسخ. حاول مرة أخرى."
				: "تعذّر نسخ الرد إلى الحافظة.";
		const message = copied
			? "نُسخ الرد إلى الحافظة."
			: "تعذّر نسخ الرد إلى الحافظة.";
		setCopyAnnouncement(announcement);
		notify({ type: copied ? "success" : "error", message });
	};
	const insertOutput = async (text: string) => {
		if (!onUseOutput) return;
		try {
			await onUseOutput(text);
			notify({ type: "success", message: "أُدرج الرد في المحرر." });
		} catch {
			notify({ type: "error", message: "تعذّر استخدام الرد في المحرر." });
		}
	};
	const floating = presentation === "quick" && !isBroadcastScreen && !isHidden ? launcherPosition : null;
	const resetPosition = floating && typeof window !== "undefined" && isMidone
			? (() => {
				const area = workspaceFloatingArea();
				const launcher = launcherRef.current?.getBoundingClientRect();
				const h = launcher?.height || 44, w = launcher?.width || 46;
				return placeWorkspaceDock({ x: floating.x, y: floating.y+h+4, width: 132, height: 44 }, area,
					[...otherWorkspaceDocks('assistant'), { ...floating, width:w, height:h }]);
			})()
			: null;
	const blocked = useLauncherClearance(launcherSlot && !draggingLauncher ? floating : null, resetPosition);
	if (isBroadcastScreen || isHidden) return null;
	if (presentation === "quick") {
		const visiblePosition = blocked && !draggingLauncher ? null : floating;
		const launcher = (
			<>
				<button
					ref={launcherRef}
					className={`aiw-launcher${visiblePosition ? " aiw-launcher-positioned" : ""}`}
					style={
						visiblePosition
							? { left: visiblePosition.x, top: visiblePosition.y }
							: undefined
					}
					type="button"
					aria-label="فتح مساحة الذكاء الاصطناعي. محادثة عامة مع مساعد مدار. حرّك الزر بالضغط مع السحب أو باستخدام Alt مع الأسهم."
					aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight Alt+Home"
					title="مساعد مدار العام · اسحب لتحريك الزر أو استخدم Alt مع الأسهم. اضغط Alt مع Home لإعادته إلى شريط الأدوات"
					onPointerDown={handleLauncherPointerDown}
					onPointerMove={handleLauncherPointerMove}
					onPointerUp={finishLauncherDrag}
					onPointerCancel={finishLauncherDrag}
					onKeyDown={handleLauncherKeyDown}
					onClick={() => {
						if (suppressLauncherClick.current) {
							suppressLauncherClick.current = false;
							return;
						}
						onPresentationChange("panel");
					}}
				>
					<MessageSquarePlus aria-hidden="true" size={21} />
					<span>مساعد عام</span>
				</button>
				{visiblePosition && resetPosition && (
					<button
						type="button"
						className="aiw-launcher-dock-reset"
						style={{ left: resetPosition.x, top: resetPosition.y }}
						aria-label="إرساء مساعد مدار في الشريط"
						title="إعادة زر مساعد مدار إلى الشريط العلوي"
						onClick={resetLauncherPosition}
					>
						<RotateCcw aria-hidden="true" size={13} />
						<span>إرساء في الشريط</span>
					</button>
				)}
				<span className="aiw-sr-only" aria-live="polite">
					{launcherAnnouncement}
				</span>
			</>
		);
        return launcherSlot ? createPortal(launcher, launcherSlot) : launcher;
    }
    return (
        <>
            {presentation === "full" && (
				<div
					className="aiw-backdrop"
					role="presentation"
					aria-hidden="true"
					onClick={onHide}
				/>
			)}
			<aside
				ref={dockRef}
				className={`aiw-dock aiw-${presentation}`}
				dir="rtl"
				style={{ "--aiw-width": `${width}px` } as React.CSSProperties}
				aria-label="مساحة مساعد مدار"
				role={isModalDialog ? "dialog" : undefined}
				aria-modal={isModalDialog ? true : undefined}
				tabIndex={-1}
				onKeyDown={handleDockKeyDown}
			>
				<header className="aiw-header">
					<div className="aiw-heading">
						<span className="aiw-mark" aria-hidden="true">
							م
						</span>
						<div>
							<strong>مساعد مدار</strong>
							<span>{isMobileViewport ? activeAreaTitle : workspaceTitle}</span>
						</div>
					</div>
					<div className="aiw-head-actions">
						{area === "chat" && areaAvailable && !mobileHistoryOpen && !temporary && (
							<button className="aiw-new-mobile" type="button"
								onClick={createConversation} disabled={list.loading || sending}
								aria-label="إنشاء محادثة جديدة" title="محادثة جديدة">
								<MessageSquarePlus size={18} aria-hidden />
							</button>
						)}
						{area === "chat" && areaAvailable && (
							<button className="aiw-layout-action"
								type="button"
								aria-label="محادثة سريعة"
								title="محادثة سريعة"
								onClick={() => onPresentationChange("compact")}
								disabled={presentation === "compact"}
							>
								<MessageSquare size={17} />
							</button>
						)}
						<button className="aiw-layout-action"
							type="button"
							aria-label="ملء الشاشة"
							title="ملء الشاشة"
							onClick={() => onPresentationChange("full")}
							disabled={presentation === "full"}
						>
							<Maximize2 size={17} />
						</button>
						<button
							type="button"
							aria-label="تصغير مساحة المساعد"
							title="تصغير"
							onClick={onHide}
						>
							<PanelRightClose size={17} />
						</button>
						{(presentation === "compact" || presentation === "full") && (
							<button className="aiw-layout-action"
								type="button"
								aria-label="فتح اللوحة الجانبية"
								title="لوحة جانبية"
								onClick={() => onPresentationChange("panel")}
							>
								<Minimize2 size={17} />
							</button>
						)}
						<button
							ref={closeButtonRef}
							type="button"
							aria-label="إغلاق مساحة المساعد"
							title="إغلاق"
							onClick={onClose}
						>
							<X size={18} />
						</button>
					</div>
				</header>
				{presentation === "panel" && (
					<label className="aiw-resize">
						<span>عرض المساحة</span>
						<input
							type="range"
							min="340"
							max="680"
							step="20"
							value={width}
							onChange={(event) => changeWidth(Number(event.target.value))}
							aria-label="تغيير عرض مساحة المساعد"
						/>
						<span>{width}px</span>
					</label>
				)}
				{visibleAreas.length > 0 && (
					<nav className="aiw-areas" aria-label="مساحات المساعد">
						{visibleAreas.map((item) => {
							const Icon = areaIcons[item.id];
							return (
							<button
								type="button"
								key={item.id}
								aria-label={item.label}
								title={item.label}
								className={area === item.id ? "is-active" : ""}
								aria-current={area === item.id ? "page" : undefined}
								onClick={() => onAreaChange(item.id)}
							>
								{isMobileViewport ? <Icon size={18} aria-hidden /> : item.label}
							</button>
							);
						})}
					</nav>
				)}
				{canReview && reviewing ? <AiOversight key={JSON.stringify([userId, dbScope])} close={() => setReviewing(false)} /> : <div
					className={`aiw-body${mobileHistoryOpen ? " aiw-history-open" : ""}`}
				>
					<section
						className="aiw-history"
						id="aiw-thread-history"
						aria-label="المحادثات"
					>
						{temporary ? <p className="aiw-empty">سجل المحادثات مخفي أثناء المحادثة المؤقتة.</p> : <>
						<div className="aiw-history-top">
							<h2>{canReview ? "محادثاتي" : "المحادثات"}</h2>
							<button
								type="button"
								onClick={createConversation}
                                disabled={list.loading || sending}
                                aria-label="إنشاء محادثة جديدة"
								title="محادثة جديدة"
							>
								<MessageSquarePlus size={17} /><span>جديدة</span>
							</button>
						</div>
						{canReview && <button type="button" className="min-h-11 text-sm font-bold underline" disabled={sending}
							onClick={() => setReviewing(true)}>الكل (للقراءة فقط)</button>}
						<label className="aiw-search">
							<Search size={16} aria-hidden="true" />
							<input
								value={list.query}
								onChange={(event) => list.setQuery(event.target.value)}
								placeholder="ابحث في المحادثات"
								aria-label="البحث في المحادثات"
							/>
						</label>
						<div
							className="aiw-history-filters"
							role="group"
							aria-label="حالة المحادثات"
						>
							<button
								type="button"
								aria-pressed={list.state === "active"}
								onClick={() => list.setState("active")}
							>
								النشطة
							</button>
							<button
								type="button"
								aria-pressed={list.state === "archived"}
								onClick={() => list.setState("archived")}
							>
								المؤرشفة
							</button>
						</div>
						<div className="aiw-thread-list" aria-live="polite">
							{list.threads.map((thread) => (
								<div
									className={`aiw-thread ${thread.id === selectedThreadId ? "is-selected" : ""}`}
									key={thread.id}
								>
									{editingId === thread.id ? (
										<form
											onSubmit={async (event) => {
												event.preventDefault();
												const updated = await list.rename(thread, rename);
												if (updated) setEditingId(null);
											}}
										>
											<input
												value={rename}
												maxLength={160}
												onChange={(event) => setRename(event.target.value)}
												aria-label="عنوان المحادثة الجديد"
												autoFocus
											/>
											<button type="submit" disabled={list.loading}>
												حفظ
											</button>
											<button type="button" onClick={() => setEditingId(null)}>
												إلغاء
											</button>
										</form>
									) : (
										<>
											<button
												className="aiw-thread-select"
												type="button"
												onClick={() => chooseThread(thread)}
												aria-current={
													thread.id === selectedThreadId ? "true" : undefined
												}
											>
												{thread.title}
											</button>
											<button
												type="button"
												aria-label={`إعادة تسمية ${thread.title}`}
												title="إعادة تسمية"
												onClick={() => {
													setRename(thread.title);
													setEditingId(thread.id);
												}}
											>
												<Pencil size={15} />
											</button>
											{list.state === "active" ? (
												<button
													type="button"
													aria-label={`أرشفة ${thread.title}`}
													title={
														thread.id === selectedThreadId && list.draftDirty
															? "احفظ المسودة قبل الأرشفة"
															: "أرشفة"
													}
													onClick={async () => {
														const archived = await list.setArchived(
															thread,
															true,
														);
														if (archived && thread.id === selectedThreadId)
															onSelectThread(null);
													}}
													disabled={
														thread.id === selectedThreadId && list.draftDirty
													}
												>
													<Archive size={15} />
												</button>
											) : (
												<button
													type="button"
													aria-label={`استعادة ${thread.title}`}
													title="استعادة"
													onClick={() => void list.setArchived(thread, false)}
												>
													<RotateCcw size={15} />
												</button>
											)}
										</>
									)}
								</div>
							))}
							{!list.loading && !list.error && list.threads.length === 0 && (
								<p className="aiw-empty">لا توجد محادثات هنا بعد.</p>
							)}
							{list.loading && (
								<p className="aiw-muted" role="status">
									جارٍ تحميل المحادثات…
								</p>
							)}
							{list.error && (
								<div className="aiw-error" role="alert">
									<span>{list.error}</span>
									<button type="button" onClick={() => void list.refresh()}>
										إعادة المحاولة
									</button>
								</div>
							)}
						</div>
						</>}
					</section>
					<section className="aiw-conversation" aria-label={title}>
						<div className="aiw-conversation-title">
							<div>
								<h1>{area === "chat" ? title : workspaceTitle}</h1>
								{!temporary && selected?.supervised && <small>محادثة خاضعة للإشراف</small>}
                                {projectTitle ? <small>{projectTitle}</small> : area === "chat" && context &&
                                  (context.action ? <button className="aiw-context-link" type="button" title={context.label}
                                    onClick={context.action.open}>{context.action.label}</button> : <small>{context.label}</small>)}
							</div>
							<button
								type="button"
								className="aiw-mobile-history-toggle"
								aria-label={
									mobileHistoryOpen
										? "إخفاء قائمة المحادثات"
										: "عرض قائمة المحادثات"
								}
								aria-controls="aiw-thread-history"
								aria-expanded={mobileHistoryOpen}
								onClick={() => setMobileHistoryOpen((value) => !value)}
							>
								{mobileHistoryOpen ? (
									<ChevronUp size={18} />
								) : (
									<ChevronDown size={18} />
								)}
								<span>المحادثات</span>
							</button>
						</div>
						{areaAvailable && area === "chat" && contextStrip}
						{!areaAvailable ? (
							<div className="aiw-area-host">
								<p>هذه المساحة غير متاحة لهذا الحساب.</p>
							</div>
						) : area !== "chat" ? (
							<div className="aiw-area-host">
								{renderArea ? (
									renderArea(area)
								) : (
									<p>لا تتوفر هذه المساحة داخل اللوحة الآن.</p>
								)}
							</div>
						) : (
							<div className="aiw-messages" aria-live="off" ref={messagePane}
								onScroll={({ currentTarget: pane }) => {
									followLatest.current = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 48;
								}}>
								<span className="aiw-sr-only" aria-live="polite">
									{copyAnnouncement}
								</span>
								{historyError && (
									<div className="aiw-history-error" role="alert">
										<span>{historyError}</span>
										{onRetryHistory && (
											<button type="button" onClick={onRetryHistory}>
												إعادة المحاولة
											</button>
										)}
									</div>
								)}
								{orderedMessages.length ? (
									orderedMessages.map((message, index) => (
										<article
											className={`aiw-message aiw-message-${message.role}`}
											key={message.id}
										>
												{message.model && <details className="aiw-reply-origin">
													<summary><bdi>{message.model}</bdi>{message.interrupted && " · رد غير مكتمل"}</summary>
													{message.instructions?.join("، ") || "لا توجد تفاصيل إضافية"}
												</details>}
											{message.role === "assistant"
												? <Answer text={message.text} result={message.webResult} formatted={formattedAnswers && !message.streaming && !message.interrupted} />
												: <p><bdi dir="auto">{message.text}</bdi></p>}
											{message.role === "assistant" && !message.streaming && !message.interrupted && orderedMessages[index - 1]?.role === "user" && (
                          <ClaimReview request={orderedMessages[index - 1].text} response={message.text} />
                        )}
                        {message.role === "assistant" && !message.streaming && !message.interrupted && message.text && stylebook && hasStyleRules && (() => {
                          const styleReport = checkEditorialStyleCompliance(message.text, stylebook);
                          return styleReport.count > 0 ? (
                            <details className="my-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs text-amber-900">
                              <summary className="cursor-pointer font-semibold">تنبيهات الدليل الأسلوبي ({styleReport.count})</summary>
                              <ul className="mt-1 list-disc space-y-0.5 ps-4">
                                {styleReport.violations.slice(0, 4).map((v, vIdx) => (
                                  <li key={vIdx}>{v.label}: «{v.term}»{v.replacement ? ` ← البديل المقترح: «${v.replacement}»` : ''}</li>
                                ))}
                              </ul>
                            </details>
                          ) : (
                            <p className="mt-1 text-[11px] font-semibold text-emerald-700">✓ متوافق مع الدليل الأسلوبي</p>
                          );
                        })()}
                        {message.role === "assistant" && (
												<>
													<span className="aiw-sr-only" aria-live="polite">
														{message.streaming
															? "جارٍ إنشاء الرد."
															: "رد جديد من المساعد."}
													</span>
													{message.text && (
														<div className="aiw-message-actions">
															<button
																type="button"
																aria-label="نسخ الرد"
																title="نسخ الرد"
																onClick={(event) =>
																	void copyOutput(
																		message.text,
																		event.currentTarget,
																	)
																}
															>
																<Copy size={16} />
																<span className="aiw-sr-only">نسخ الرد</span>
															</button>
															{allowRegeneration && onSend && !temporary && index > 0 && isForkableAiMessage(orderedMessages[index - 1]) && (
																<button type="button" title="إعادة التوليد بالنموذج المختار" aria-label="إعادة التوليد بالنموذج المختار"
																	disabled={!canDraft || sending || !!message.streaming}
																	onClick={() => {
																		const original = orderedMessages[index - 1];
																		void onSend(original.text, original.id.replace(/-input$/, ""));
																	}}>
																	<RotateCcw size={16} />
																</button>
															)}
															{onUseOutput && (
																<button
																	type="button"
																	disabled={message.streaming || message.interrupted}
																	aria-label="استخدام الرد في المحرر"
																	title="استخدام الرد في المحرر"
																	onClick={() =>
																		void insertOutput(message.text)
																	}
																>
																	<ArrowDownToLine size={16} />
																	<span className="aiw-sr-only">
																		استخدام الرد في المحرر
																	</span>
																</button>
															)}
														</div>
													)}
												</>
											)}
											{onForkMessage &&
												isForkableAiMessage(message, temporary) && (
													<div className="aiw-message-actions">
														<button
															type="button"
															aria-label="تفرّع لتعديل الرسالة"
															title="تفرّع لتعديل الرسالة"
															disabled={forking || Boolean(pendingFork)}
															onClick={() => requestFork(message)}
														>
															<GitBranch size={16} />
															<span className="aiw-sr-only">
																تفرّع لتعديل الرسالة
															</span>
														</button>
													</div>
												)}
										</article>
									))
								) : (
									!report && (startPanel ?? <p className="aiw-welcome">اكتب رسالتك لبدء المحادثة.</p>)
								)}
								{report}
							</div>
						)}
						{area === "chat" && areaAvailable && <form
							className="aiw-composer"
							onSubmit={(event) => {
								event.preventDefault();
								submit();
							}}
						>
							{composerOptions && (
								<div className="aiw-composer-options">{composerOptions}</div>
							)}
							{generationNotice && (
								<p className="aiw-generation-notice" role="status">
									{generationNotice}
								</p>
							)}
							{temporary && (
								<span className="aiw-temporary-indicator">
									مؤقتة · لن تُحفظ في سجل المحادثة
								</span>
							)}
							{(quickChecks || (!sending && (canDraft || !selectedThreadId))) && (
								<div className="aiw-composer-disclosure">
									<button className="aiw-tools-toggle" type="button" aria-label="أدوات ومقترحات المحادثة" aria-expanded={composerToolsExpanded}
										aria-controls={composerToolsId}
										onClick={() => setComposerToolsChoice(!composerToolsExpanded)}>
										{composerToolsExpanded ? <ChevronUp size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
										<span>أدوات ومقترحات المحادثة</span>
									</button>
									<div id={composerToolsId} className="aiw-composer-tools-content" hidden={!composerToolsExpanded}>
										{quickChecks}
							{proactive && !sending && (canDraft || !selectedThreadId) && (
                                <NextStep key={selectedThreadId ?? 'new'} disabled={list.loading}
                                  context={{ ...proactive, domain: suggestionDomain, draft: composerDraft, answer: lastReply?.text }}
                                  insert={text => {
                                    if (!composerDraft.trim()) { void start(text); return; }
                                    changeComposerDraft(composerDraft + "\n" + text);
                                    dockRef.current?.querySelector<HTMLTextAreaElement>("#aiw-draft")?.focus();
                                  }} />
                            )}
							{!proactive && !composerDraft.trim() && !sending && (canDraft || !selectedThreadId) && (
                                <QuickSuggestions disabled={list.loading}
                                    starter={!freeMode && !lastReply ? context?.starter : undefined}
                                    area={freeMode ? "free" : lastReply ? "followUp" : suggestionDomain ?? "general"}
                                    onChoose={text => void start(text)} />
                            )}
                            <div className="aiw-composer-tools">
								{!temporary && canDraft && !sending && <WorkspaceTemplates key={selectedThreadId}
									available={12000 - composerDraft.length - (composerDraft ? 1 : 0)}
									insert={text => {
										changeComposerDraft((composerDraft ? composerDraft + "\n" : "") + text);
										dockRef.current?.querySelector("textarea")?.focus();
									}} />}
							</div>
                            {localVoice && canDraft && !sending && (
								<details className="rounded-lg border border-slate-200 px-2 py-1 text-xs" onToggle={event => setVoiceOpen(event.currentTarget.open)}>
									<summary className="min-h-8 cursor-pointer font-medium">{cloudSpeech ? 'القراءة الصوتية والإملاء' : 'الصوت على الجهاز'}</summary>
									{voiceOpen && cloudSpeech && !temporary && !projectId && selectedThreadId && lastReply && !lastReply.interrupted &&
										<AiSpeechReview key={selectedThreadId + lastReply.id} threadId={selectedThreadId}
											outputId={lastReply.id} onAttempt={onVoiceAttempt} />}
									{voiceOpen && <AiWorkspaceVoice key={temporary ? 'temporary' : selectedThreadId}
										allowSpeech={browserSpeech} onVoiceAttempt={onVoiceAttempt}
										text={lastReply?.text}
										onInsertTranscript={text => {
											const next = (composerDraft ? composerDraft + '\n' : '') + text;
											if (next.length > 12_000) {
												notify({ type: 'warning', message: 'بلغت المسودة حدها ولا تتسع للنص المملى.' });
												return;
											}
											changeComposerDraft(next);
										}} />}
								</details>
							)}
									</div>
								</div>
							)}

							{(selectedThreadId || temporary) && <>
                            <label className="sr-only" htmlFor="aiw-draft">
								{temporary ? "اكتب رسالة مؤقتة" : "اكتب رسالتك"}
							</label>
							{canDraft && !sending && <SlashCommands draft={composerDraft} onPick={text => {
								changeComposerDraft(text);
								window.setTimeout(() => dockRef.current?.querySelector<HTMLTextAreaElement>("#aiw-draft")?.focus(), 0);
							}} />}
							<textarea
								key={temporary ? "temporary" : "saved"}
								id="aiw-draft"
								dir="auto"
								aria-describedby="aiw-compose-hint"
								value={composerDraft}
								onChange={(event) => { inputRevision.current++; changeComposerDraft(event.target.value); }}
								placeholder={freeMode ? "اسأل عن أي موضوع…" : "ما الذي تريد العمل عليه؟"}
								onKeyDown={event => {
									if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.repeat) return;
									if (!event.ctrlKey && !event.metaKey && window.matchMedia('(pointer: coarse)').matches) return;
									if (!localReport && !freeMode && !proactive && !event.ctrlKey && !event.metaKey) return;
									event.preventDefault();
									event.currentTarget.form?.requestSubmit();
								}}
								rows={isMobileViewport ? 1 : 2}
								maxLength={12_000}
								disabled={!canDraft}
							/>
							</>}

							{!temporary && list.draftLoading && (
								<span className="aiw-draft-status" role="status">
									جارٍ تحميل المسودة…
								</span>
							)}
							{!isMobileViewport && saveDraftButton}
							{!temporary && list.incoming && (
								<div className="aiw-draft-error" role="alert">
									<span>حُفظت نسخة أحدث على جهاز آخر. بقي نصك في المحرر.</span>
									<details><summary>مقارنة بالنسخة المحفوظة</summary>
										<p dir="auto">{list.incoming.text || "المسودة المحفوظة فارغة"}</p>
									</details>
									<button type="button" onClick={() => list.resolveDraft("mine")}>متابعة تحرير نصي</button>
									<button type="button" onClick={() => list.resolveDraft("saved")}>استبدال نصي بالمحفوظ</button>
								</div>
							)}
							{!temporary && list.draftError && !list.incoming && (
								<div className="aiw-draft-error" role="alert">
									<span>{list.draftError}</span>
									<button
										type="button"
										onClick={() => selected && void (list.draftDirty ? list.checkDraft() : list.loadDraft(selected.id))}
									>
										{list.draftDirty ? "فحص النسخة المحفوظة" : "تحميل النسخة المحفوظة"}
									</button>
								</div>
							)}
							{pendingSelection !== undefined && (
								<div className="aiw-unsaved" role="alert">
									<span>
										لديك مسودة غير محفوظة. احفظها قبل الانتقال أو تجاهل
										التغييرات.
									</span>
									<button
										type="button"
										onClick={() => void openPending(true)}
										disabled={list.draftSaving}
									>
										حفظ ثم انتقال
									</button>
									<button type="button" onClick={() => void openPending(false)}>
										تجاهل والانتقال
									</button>
									<button
										type="button"
										onClick={() => setPendingSelection(undefined)}
									>
										إلغاء
									</button>
								</div>
							)}
							{pendingFork && onForkMessage && (
								<div className="aiw-unsaved" role="alert">
									<span>
										لديك مسودة غير محفوظة. احفظها أو تجاهلها قبل إنشاء فرع من
										الرسالة.
									</span>
									<button
										type="button"
										onClick={() => void continueFork(true)}
										disabled={list.draftSaving || forking}
									>
										حفظ ثم تفرّع
									</button>
									<button
										type="button"
										onClick={() => void continueFork(false)}
										disabled={forking}
									>
										تجاهل المسودة ثم تفرّع
									</button>
									<button type="button" onClick={() => setPendingFork(null)}>
										إلغاء
									</button>
								</div>
							)}
							<div className="aiw-composer-footer" data-offline-model={!onSend || undefined}>
								{isMobileViewport && saveDraftButton}
							{composerDraft && (
								<div className="aiw-draft-actions" role="group" aria-label="أدوات الرسالة">
								{onWebSearch && !localReport && <button type="button" className="aiw-search-now"
									disabled={!canDraft || !composerDraft.trim() || sending || (!temporary && !!list.incoming)}
									title="البحث بالرسالة فقط دون السجل أو المرفقات"
									onClick={() => submit(onWebSearch)}>
									<Globe size={18} aria-hidden /><span>بحث الويب الآن</span>
								</button>}
								<button
									className="aiw-clear-draft"
									title="مسح النص"
									aria-label="مسح النص"
									type="button"
									onClick={() => changeComposerDraft("")}
								>
									<Eraser size={18} aria-hidden />
								</button>
								</div>
							)}
								<small id="aiw-compose-hint">
									{temporary && !onSend && "لا يُحفظ النص المؤقت. "}
									{localReport ? "قراءة محلية فقط دون إرسال للنموذج أو حفظ الإجابة في المحادثة." : !onSend ? modelHint : temporary
										? "الرسالة المؤقتة سترسل دون إضافتها إلى سجل المحادثة."
										: selectedThreadId ? (composerDraft.length >= 10000
											? `متبقٍ ${12000 - composerDraft.length} حرفًا`
											: isMobileViewport ? "تُحفظ الردود هنا" : freeMode || proactive ? "Enter للإرسال · Shift+Enter لسطر جديد" : "Ctrl+Enter للإرسال")
										: "ابدأ محادثة أو اختر اقتراحًا لتعديله."}
								</small>
								{!temporary && !selectedThreadId && !sending ? (
                                    <button type="button" className="aiw-begin" disabled={list.loading} onClick={() => void start()}>
                                      <MessageSquarePlus size={16} aria-hidden /> بدء محادثة
                                    </button>
                                ) : sending && onStop ? (
									<button className="aiw-stop" type="button" onClick={onStop}>
										<X size={16} />
										<span>إيقاف</span>
									</button>
								) : (
									<button
										type="submit"
										disabled={
											!canDraft || (!temporary && !!list.incoming) ||
											(!onSend && !localReport) ||
											!composerDraft.trim() ||
											sending
										}
										title={localReport ? localLabel : onSend ? "إرسال الرسالة" : "الإرسال غير متاح بعد"}
									>
										<Send size={16} />
										<span>{sending ? "جارٍ الإرسال…" : "إرسال"}</span>
									</button>
								)}
							</div>
						</form>}
					</section>
				</div>}
			</aside>
		</>
	);
};
