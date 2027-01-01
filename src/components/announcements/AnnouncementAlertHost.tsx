import { Check, Megaphone, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useModalFocus } from "../../hooks/useModalFocus";
import { announcementsApi } from "../../services/announcements";
import { shareAnnouncementStates } from "../../services/announcementNotices";
import { dataStore } from "../../services/dataStore";
import {
	type AnnouncementRecord,
	announcementNeedsAcknowledgment,
	formatAnnouncementDate,
} from "../../shared/announcements";
import type { User } from "../../types";
import { AnnouncementBody } from "./AnnouncementBody";
import { AnnouncementInteraction } from "./AnnouncementInteraction";

const soundKey = (userId: string) => `madar-announcement-sound:${userId}`;
function storedSoundPreference(userId: string) {
	try {
		return localStorage.getItem(soundKey(userId)) === "on";
	} catch {
		return false;
	}
}

export function AnnouncementAlertHost({
	currentUser,
	onAir = false,
	onRecords,
	readingDetail = false,
}: {
	currentUser: User;
	onAir?: boolean;
	readingDetail?: boolean;
	onRecords?: (rows: AnnouncementRecord[]) => void;
}) {
	return (
		<AnnouncementQueue
			key={currentUser.id}
			currentUser={currentUser}
			suspended={onAir || readingDetail}
			onRecords={onRecords}
		/>
	);
}

function AnnouncementQueue({
	currentUser,
	suspended,
	onRecords,
}: {
	currentUser: User;
	suspended: boolean;
	onRecords?: (rows: AnnouncementRecord[]) => void;
}) {
	const [rows, setRows] = useState<AnnouncementRecord[]>([]);
	useEffect(() => shareAnnouncementStates(currentUser.id, rows), [currentUser.id, rows]);
	useEffect(() => { onRecords?.(rows); }, [rows, onRecords]);
	const [visible, setVisible] = useState(
		() => document.visibilityState === "visible",
	);
	const [dirty, setDirty] = useState(false);
	const [discard, setDiscard] = useState(false);
	const request = useRef(0);
	const [soundEnabled, setSoundEnabled] = useState(() =>
		storedSoundPreference(currentUser.id),
	);
	const [soundBlocked, setSoundBlocked] = useState(false);
	const [ackError, setAckError] = useState("");
	const [ackPending, setAckPending] = useState(false);
	const sounded = useRef(new Set<string>());
	const displayed = useRef(new Set<string>());
	const [openedId, setOpenedId] = useState<string | null>(null);
	const dialogRef = useRef<HTMLElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	const refresh = useCallback(async () => {
		const serial = ++request.current;
		try {
			const next = await announcementsApi.list();
			if (serial === request.current) setRows(next);
		} catch {
			/* Poll again after a temporary connection failure. */
		}
	}, []);
	const pending = rows
		.filter((a) => announcementNeedsAcknowledgment(a, currentUser.id))
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	const current = pending[0];
	const [editing, setEditing] = useState(false);
	useEffect(() => {
		const check = () => {
			const field = document.activeElement;
			setEditing(field instanceof HTMLElement && !dialogRef.current?.contains(field)
				&& (field.isContentEditable || field.matches('textarea, input:not([type]), input[type="text"], input[type="search"]')));
		};
		check();
		document.addEventListener("focusin", check);
		document.addEventListener("focusout", check);
		return () => {
			document.removeEventListener("focusin", check);
			document.removeEventListener("focusout", check);
		};
	}, []);
	const showing = !!current && visible && !suspended && !editing;
	useEffect(() => {
		if (!showing || !current || displayed.current.has(current.id)) return;
		const frame = requestAnimationFrame(() => {
			if (
				document.visibilityState !== "visible" ||
				!dialogRef.current?.getClientRects().length
			)
				return;
			displayed.current.add(current.id);
			void announcementsApi
				.view(current.id)
				.catch(() => displayed.current.delete(current.id));
		});
		return () => cancelAnimationFrame(frame);
	}, [current, showing]);
	useEffect(() => {
		setOpenedId(null);
		setAckError("");
		setDirty(false);
		setDiscard(false);
		if (scrollRef.current) scrollRef.current.scrollTop = 0;
	}, [current?.id]);
	useModalFocus(showing, dialogRef, {
		close: () => undefined,
		global: true,
		initialFocus: () => dialogRef.current,
	});
	useEffect(() => {
		void refresh();
		const timer = window.setInterval(() => {
			if (document.visibilityState === "visible") void refresh();
		}, 15000);
		const onFocus = () => void refresh();
		const onVisibility = () => {
			setVisible(document.visibilityState === "visible");
			if (document.visibilityState === "visible") void refresh();
		};
		const unsubscribe = dataStore.subscribe((event) => {
			if (
				event.type === "data-changed" &&
				event.collections.some(
					(name) => name === "announcements" || name === "announcementAcks",
				)
			)
				void refresh();
		});
		window.addEventListener("focus", onFocus);
		document.addEventListener("visibilitychange", onVisibility);
		return () => {
			window.clearInterval(timer);
			document.removeEventListener("visibilitychange", onVisibility);
			window.removeEventListener("focus", onFocus);
			unsubscribe();
		};
	}, [refresh]);
	useEffect(() => {
		if (
			!current ||
			!showing ||
			!soundEnabled ||
			soundBlocked ||
			sounded.current.has(current.id)
		)
			return;
		try {
			const AudioCtor =
				window.AudioContext || (window as any).webkitAudioContext;
			if (!AudioCtor) throw new Error("Audio is unavailable");
			const context = new AudioCtor();
			if (context.state === "suspended") {
				setSoundBlocked(true);
				void context.close();
				return;
			}
			const oscillator = context.createOscillator();
			const gain = context.createGain();
			oscillator.frequency.value = 880;
			gain.gain.setValueAtTime(0.12, context.currentTime);
			gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.35);
			oscillator.connect(gain);
			gain.connect(context.destination);
			oscillator.onended = () => void context.close();
			oscillator.start();
			sounded.current.add(current.id);
			oscillator.stop(context.currentTime + 0.35);
		} catch {
			setSoundBlocked(true);
		}
	}, [current?.id, showing, soundEnabled, soundBlocked]);
	if (!current) return null;
	const enableSound = async () => {
		const enabled = !soundEnabled || soundBlocked;
		try {
			if (enabled) {
				const AudioCtor =
					window.AudioContext || (window as any).webkitAudioContext;
				const context = new AudioCtor();
				await context.resume();
				await context.close();
			}
		} catch {
			setSoundBlocked(true);
			return;
		}
		setSoundEnabled(enabled);
		setSoundBlocked(false);
		try {
			localStorage.setItem(soundKey(currentUser.id), enabled ? "on" : "off");
		} catch {
			/* This setting lasts for this visit. */
		}
	};
	const acknowledge = async (discardAnswer = false) => {
		if (ackPending) return;
		if (dirty && !discardAnswer) {
			setDiscard(true);
			return;
		}
		setAckPending(true);
		setAckError("");
		try {
			await announcementsApi.acknowledge(current.id);
			setRows((previous) => previous.filter((row) => row.id !== current.id));
			await refresh();
		} catch (error: any) {
			setAckError(
				error?.message ||
					"تعذر تسجيل الاطلاع. تحقق من الاتصال ثم أعد المحاولة.",
			);
		} finally {
			setAckPending(false);
		}
	};
	return (
		<div
			className={
				showing
					? "fixed inset-0 z-[115] flex items-center justify-center bg-slate-950/55 p-2 sm:p-4"
					: "hidden"
			}
			role="presentation"
		>
			<section
				ref={dialogRef}
				role="alertdialog"
				aria-modal="true"
				aria-labelledby="announcement-alert-title"
				tabIndex={-1}
				className="flex max-h-[calc(100dvh-2rem)] w-full min-w-0 max-w-xl flex-col overflow-y-auto rounded-xl bg-white shadow-2xl"
				dir="rtl"
			>
				<div
					ref={scrollRef}
					className="min-h-24 overflow-y-auto overscroll-contain px-4 pb-4 text-sm leading-7 text-slate-800 sm:px-5"
				>
					<header className="mb-3 flex items-start gap-3 border-b border-slate-200 py-3 text-slate-900">
						<Megaphone
							aria-hidden="true"
							size={21}
							className="mt-1 shrink-0 text-blue-700"
						/>
						<div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
							<h2 id="announcement-alert-title" className="text-base font-bold">
								تعميم إداري جديد
							</h2>
							<p className="text-xs leading-5 text-slate-600">
								{current.authorName} ·{" "}
								{formatAnnouncementDate(current.createdAt)}
							</p>
						</div>
						{pending.length > 1 && (
							<span className="text-xs font-semibold text-slate-700">
								١ من {pending.length.toLocaleString("ar")}
							</span>
						)}
					</header>
					<h3 className="mb-2 text-lg font-bold leading-7 text-slate-900 [overflow-wrap:anywhere]">
						{current.title}
					</h3>
					<AnnouncementBody
						announcement={current}
						className={openedId === current.id ? "" : "line-clamp-6"}
					/>
					{current.interaction && (
						<AnnouncementInteraction
							key={current.id}
							announcement={current}
							onDirtyChange={setDirty}
							onSaved={(response) => {
								request.current++;
								setDiscard(false);
								setRows((previous) =>
									previous.map((row) =>
										row.id === current.id ? { ...row, response } : row,
									),
								);
							}}
						/>
					)}
				</div>
				<div className="shrink-0 border-t border-slate-200 px-3 py-2 sm:px-5">
					{dirty && discard ? (
						<div
							role="alert"
							className="flex flex-wrap items-center gap-2 text-sm"
						>
							<p className="w-full text-slate-900">
								لم ترسل إجابتك. سيؤدي تأكيد الاطلاع الآن إلى تجاهلها.
							</p>
							<button
								type="button"
								className="min-h-11 rounded-lg border border-slate-300 px-3 font-semibold text-slate-900"
								onClick={() => setDiscard(false)}
							>
								العودة للإجابة
							</button>
							<button
								type="button"
								disabled={ackPending}
								className="min-h-11 rounded-lg px-3 font-semibold text-blue-800"
								onClick={() => void acknowledge(true)}
							>
								تجاهل الإجابة وتأكيد الاطلاع
							</button>
						</div>
					) : (
						<div className="flex flex-wrap items-center gap-2">
							<button
								type="button"
								onClick={() =>
									void announcementsApi
										.open(current.id)
										.then(() => setOpenedId(current.id))
										.catch((failure) =>
											setAckError(failure?.message || "تعذر تسجيل فتح التعميم"),
										)
								}
								disabled={openedId === current.id}
								className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-2 text-sm font-semibold text-slate-700"
							>
								{openedId === current.id
									? "تم فتح التعميم"
									: "قراءة النص كاملاً"}
							</button>
							<button
								type="button"
								onClick={() => void enableSound()}
								aria-pressed={soundEnabled && !soundBlocked}
								aria-label={
									soundBlocked
										? "تفعيل الصوت"
										: soundEnabled
											? "إيقاف الصوت"
											: "تفعيل الصوت"
								}
								title={
									soundEnabled && !soundBlocked ? "إيقاف الصوت" : "تفعيل الصوت"
								}
								className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-2 text-sm font-semibold text-slate-700"
							>
								{soundEnabled && !soundBlocked ? (
									<Volume2 size={16} />
								) : (
									<VolumeX size={16} />
								)}{" "}
								<span className="hidden sm:inline">
									{soundEnabled && !soundBlocked
										? "إيقاف الصوت"
										: "تفعيل الصوت"}
								</span>
							</button>
							<button
								type="button"
								disabled={ackPending}
								onClick={() => void acknowledge()}
								className="ms-auto inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60"
							>
								<Check size={17} />
								{ackPending ? "جارٍ التسجيل…" : "تم الاطلاع"}
							</button>
						</div>
					)}
					{soundBlocked && (
						<p role="status" className="mt-1 text-xs text-slate-700">
							تعذّر تشغيل الصوت. اضغط زر الصوت لإعادة المحاولة.
						</p>
					)}
					{ackError && (
						<p role="alert" className="w-full text-sm text-rose-700">
							{ackError}
						</p>
					)}
				</div>
			</section>
		</div>
	);
}
