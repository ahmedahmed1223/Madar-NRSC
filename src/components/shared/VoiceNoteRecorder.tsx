import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** Records locally; the parent attaches the reviewed file through its existing upload flow. */
export function VoiceNoteRecorder({
	onRecorded,
	attachmentTypes,
	disabled = false,
	portalHost,
	suspendCapture = false,
}: {
	onRecorded: (file: File) => void | Promise<void>;
	/** Only hosts that accept audio attachments opt into the file picker. */
	attachmentTypes?: string[];
	disabled?: boolean;
	/** undefined: inline as usual; null: keep the controller private, render nothing. */
	portalHost?: HTMLElement | null;
	suspendCapture?: boolean;
}) {
	const recorder = useRef<MediaRecorder | null>(null);
	const stream = useRef<MediaStream | null>(null);
	const mounted = useRef(true);
	const captureGeneration = useRef(0);
	const captureSuspended = useRef(suspendCapture);
	captureSuspended.current = suspendCapture;
	const [recording, setRecording] = useState(false);
	const [starting, setStarting] = useState(false);
	const [seconds, setSeconds] = useState(0);
	const [file, setFile] = useState<File | null>(null);
	const [preview, setPreview] = useState("");
	const [error, setError] = useState("");
	const [sending, setSending] = useState(false);
	const stopTracks = () => {
		stream.current?.getTracks().forEach((track) => track.stop());
		stream.current = null;
	};
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			if (recorder.current?.state === "recording") recorder.current.stop();
			stopTracks();
		};
	}, []);
	useEffect(() => {
		if (!suspendCapture) return;
		captureGeneration.current++;
		// Keep only the already-captured local bytes; do not record invisibly.
		if (recorder.current?.state === "recording") recorder.current.stop();
		stopTracks();
	}, [suspendCapture]);
	useEffect(() => {
		if (!file || suspendCapture) {
			setPreview("");
			return;
		}
		const url = URL.createObjectURL(file);
		setPreview(url);
		return () => URL.revokeObjectURL(url);
	}, [file, suspendCapture]);
	useEffect(() => {
		if (!recording) return;
		const timer = window.setInterval(
			() => setSeconds((value) => value + 1),
			1000,
		);
		const limit = window.setTimeout(() => {
			if (recorder.current?.state === "recording") recorder.current.stop();
		}, 120_000);
		return () => {
			clearInterval(timer);
			clearTimeout(limit);
		};
	}, [recording]);
	const supported =
		typeof MediaRecorder !== "undefined" &&
		!!navigator.mediaDevices?.getUserMedia;
	const start = async () => {
		if (disabled || starting || recording || captureSuspended.current) return;
		const generation = captureGeneration.current;
		setStarting(true);
		setError("");
		setFile(null);
		setSeconds(0);
		try {
			const input = await navigator.mediaDevices.getUserMedia({ audio: true });
			if (!mounted.current || captureSuspended.current || generation !== captureGeneration.current) {
				input.getTracks().forEach((track) => track.stop());
				return;
			}
			stream.current = input;
			const mimeType = [
				"audio/webm;codecs=opus",
				"audio/mp4",
				"audio/ogg;codecs=opus",
			].find((type) => MediaRecorder.isTypeSupported?.(type));
			const next = new MediaRecorder(
				input,
				mimeType ? { mimeType } : undefined,
			);
			const chunks: Blob[] = [];
			next.ondataavailable = (event) => {
				if (event.data.size) chunks.push(event.data);
			};
			next.onerror = () => {
				stopTracks();
				if (mounted.current) {
					setError("تعذر تسجيل الصوت؛ أعد المحاولة");
					setRecording(false);
				}
			};
			next.onstop = () => {
				stopTracks();
				if (!mounted.current) return;
				setRecording(false);
				const type = next.mimeType.split(";")[0] || "audio/webm";
				const blob = new Blob(chunks, { type });
				if (!blob.size) {
					setError("لم يُسجّل صوت؛ أعد المحاولة");
					return;
				}
				const ext = type.includes("mp4")
					? "m4a"
					: type.includes("ogg")
						? "ogg"
						: "webm";
				setFile(new File([blob], `voice-note-${Date.now()}.${ext}`, { type }));
			};
			recorder.current = next;
			next.start();
			setRecording(true);
		} catch {
			stopTracks();
			if (mounted.current)
				setError("تعذر فتح الميكروفون؛ تحقق من إذن المتصفح واتصال HTTPS");
		} finally {
			if (mounted.current) setStarting(false);
		}
	};
	if (suspendCapture || portalHost === null) return null;
	const controls = (
		<div className="space-y-2 rounded-xl border border-slate-200 p-3">
			{!supported && (
				<p className="text-xs leading-6 text-slate-600">
					التسجيل الصوتي غير متاح في هذا المتصفح. يمكنك إرفاق ملف صوتي.
				</p>
			)}
			{supported && <div className="flex flex-wrap items-center gap-2">
				{recording ? (
					<button
						type="button"
						className="min-h-11 rounded-lg bg-rose-50 px-3 text-sm font-bold text-rose-700"
						onClick={() => recorder.current?.stop()}
					>
						إيقاف التسجيل
					</button>
				) : (
					<button
						type="button"
						disabled={disabled || starting || sending}
						className="min-h-11 rounded-lg border border-slate-200 px-3 text-sm font-bold disabled:opacity-50"
						onClick={() => void start()}
					>
						{starting ? "فتح الميكروفون…" : "تسجيل ملاحظة صوتية"}
					</button>
				)}
				<span role="status" className="text-xs text-slate-600">
					{recording ? `جارٍ التسجيل: ${seconds} ثانية` : "الحد الأقصى دقيقتان"}
				</span>
			</div>}
			{attachmentTypes?.length && (!supported || error) && !recording && !file ? (
				<label className="grid min-w-0 gap-1 text-sm font-bold">
					اختيار ملف صوتي
					<input
						type="file"
						accept={attachmentTypes.join(",")}
						disabled={disabled || starting || sending}
						className="min-h-11 w-full min-w-0 rounded-lg border border-slate-200 text-xs file:me-2 file:min-h-11 file:bg-blue-50 file:px-3 file:font-bold file:text-blue-800"
						onChange={(event) => {
							const selected = event.currentTarget.files?.[0];
							event.currentTarget.value = "";
							if (!selected) return;
							if (!selected.size || !attachmentTypes.includes(selected.type)) {
								setError("اختر ملفًا صوتيًا مدعومًا وغير فارغ");
								return;
							}
							setError("");
							setFile(selected);
						}}
					/>
				</label>
			) : null}
			{preview && (
				<div className="space-y-2">
					<audio
						controls
						src={preview}
						className="max-w-full"
						aria-label="معاينة الملاحظة الصوتية"
					/>
					<div className="flex gap-2">
						<button
							type="button"
							disabled={disabled || sending || recording}
							className="min-h-11 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white disabled:opacity-50"
							onClick={async () => {
								if (!file) return;
								setSending(true);
								setError("");
								try {
									await onRecorded(file);
									if (mounted.current) setFile(null);
								} catch {
									if (mounted.current)
										setError("تعذر إرفاق التسجيل؛ أعد المحاولة");
								} finally {
									if (mounted.current) setSending(false);
								}
							}}
						>
							{sending ? "جارٍ الإرفاق…" : "إرفاق التسجيل"}
						</button>
						<button
							type="button"
							disabled={sending}
							className="min-h-11 px-3 text-sm"
							onClick={() => setFile(null)}
						>
							حذف التسجيل
						</button>
					</div>
				</div>
			)}
			{error && (
				<p role="alert" className="text-sm text-rose-700">
					{error}
				</p>
			)}
		</div>
	);
	return portalHost ? createPortal(controls, portalHost) : controls;
}
