import { Check, Megaphone, Volume2, VolumeX } from "lucide-react";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useModalFocus } from "../../hooks/useModalFocus";
import { announcementsApi } from "../../services/announcements";
import { dataStore } from "../../services/dataStore";
import {
	type AnnouncementRecord,
	announcementNeedsAcknowledgment,
	formatAnnouncementDate,
} from "../../shared/announcements";
import type { User } from "../../types";
import { AnnouncementBody } from "./AnnouncementBody";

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
}: {
	currentUser: User;
	onAir?: boolean;
	onRecords?: (rows: AnnouncementRecord[]) => void;
}) {
	const [rows, setRows] = useState<AnnouncementRecord[]>([]);
	useEffect(() => { onRecords?.(rows); }, [rows, onRecords]);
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
	const refresh = useCallback(async () => {
		try {
			setRows(await announcementsApi.list());
		} catch {
			/* Poll again after a temporary connection failure. */
		}
	}, []);
	const pending = rows
		.filter((a) => announcementNeedsAcknowledgment(a, currentUser.id))
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	const current = pending[0];
	useEffect(() => {
		if (
			!current ||
			onAir ||
			document.visibilityState !== "visible" ||
			displayed.current.has(current.id)
		)
			return;
		displayed.current.add(current.id);
		void announcementsApi
			.view(current.id)
			.catch(() => displayed.current.delete(current.id));
	}, [current?.id, onAir]);
	useEffect(() => setOpenedId(null), [current?.id]);
	useModalFocus(!!current, dialogRef, {
		close: () => undefined,
		global: true,
		initialFocus: () => dialogRef.current?.querySelector("button"),
	});
	useEffect(() => {
		void refresh();
		const timer = window.setInterval(() => {
			if (document.visibilityState === "visible") void refresh();
		}, 15000);
		const onFocus = () => void refresh();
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
		return () => {
			window.clearInterval(timer);
			window.removeEventListener("focus", onFocus);
			unsubscribe();
		};
	}, [refresh]);
	useEffect(() => {
		if (!current || onAir || !soundEnabled || sounded.current.has(current.id))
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
			oscillator.onended = () => {
				sounded.current.add(current.id);
				void context.close();
			};
			oscillator.start();
			oscillator.stop(context.currentTime + 0.35);
		} catch {
			setSoundBlocked(true);
		}
	}, [current?.id, onAir, soundEnabled]);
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
	const acknowledge = async () => {
		if (ackPending) return;
		setAckPending(true);
		setAckError("");
		try {
			await announcementsApi.acknowledge(current.id);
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
			className="fixed inset-0 z-[115] flex items-center justify-center bg-slate-950/55 p-4"
			role="presentation"
		>
			<section
				ref={dialogRef}
				role="alertdialog"
				aria-modal="true"
				aria-labelledby="announcement-alert-title"
				tabIndex={-1}
				className="w-full max-w-xl overflow-hidden rounded-lg border border-slate-200 bg-white shadow-2xl"
				dir="rtl"
			>
				<header className="flex items-center gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4 text-slate-900">
					<Megaphone aria-hidden="true" className="text-blue-700" />
					<div>
						<h2 id="announcement-alert-title" className="text-lg font-bold">
							تعميم إداري جديد
						</h2>
						<p className="mt-1 text-sm font-semibold">{current.title}</p>
					</div>
				</header>
				<div
					className={`overflow-y-auto px-5 py-5 text-sm leading-7 text-slate-800 ${openedId === current.id ? "max-h-[65vh]" : "max-h-[30vh]"}`}
				>
					<AnnouncementBody announcement={current} />
				</div>
				<div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-4">
					<span className="text-xs text-slate-600">
						{current.authorName} · {formatAnnouncementDate(current.createdAt)}
					</span>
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
							className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
						>
							{openedId === current.id ? "تم فتح التعميم" : "قراءة النص كاملاً"}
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
							className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
						>
							{soundEnabled && !soundBlocked ? (
								<Volume2 size={16} />
							) : (
								<VolumeX size={16} />
							)}{" "}
							{soundBlocked
								? "تفعيل الصوت"
								: soundEnabled
									? "إيقاف الصوت"
									: "تفعيل الصوت"}
						</button>
						<button
							type="button"
							disabled={ackPending}
							onClick={() => void acknowledge()}
							className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60"
						>
							<Check size={17} />
							{ackPending ? "جارٍ التسجيل…" : "تم الاطلاع"}
						</button>
					</div>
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
