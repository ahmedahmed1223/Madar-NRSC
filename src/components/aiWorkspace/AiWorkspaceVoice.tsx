import { Mic, Square, Volume2 } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../services/http";
import { aiAttemptPoints } from "../../shared/aiPoints";

type SpeechAvailability =
	| "available"
	| "unavailable"
	| "downloadable"
	| "downloading";
export type LocalVoice = Pick<SpeechSynthesisVoice, "lang" | "localService">;
export type LocalRecognitionApi = {
	available?: (options: {
		langs: string[];
		processLocally: true;
	}) => Promise<SpeechAvailability>;
	new (): LocalRecognition;
};
export type LocalRecognition = {
	lang: string;
	processLocally?: boolean;
	interimResults?: boolean;
	continuous?: boolean;
	onresult: ((event: LocalRecognitionResultEvent) => void) | null;
	onerror: ((event: { error?: string }) => void) | null;
	onend: (() => void) | null;
	start: () => void;
	stop: () => void;
	abort?: () => void;
};
export type LocalRecognitionResultEvent = {
	resultIndex: number;
	results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>;
};

export function localeTag(locale: "ar" | "en" = "ar") {
	return locale === "ar" ? "ar-SA" : "en-US";
}

export function findLocalVoice<T extends LocalVoice>(
	voices: readonly T[],
	locale: "ar" | "en" = "ar",
) {
	const language = locale;
	return (
		voices.find(
			(voice) =>
				voice.localService === true && voice.lang.toLowerCase() === language,
		) ??
		voices.find(
			(voice) =>
				voice.localService === true &&
				voice.lang.toLowerCase().startsWith(`${language}-`),
		) ??
		null
	);
}

export async function hasInstalledLocalRecognition(
	api: Pick<LocalRecognitionApi, "available"> | undefined,
	language: string,
) {
	if (typeof api?.available !== "function") return false;
	try {
		return (
			(await api.available({ langs: [language], processLocally: true })) ===
			"available"
		);
	} catch {
		return false;
	}
}

type SpeechWindow = Window & {
	SpeechRecognition?: LocalRecognitionApi;
	webkitSpeechRecognition?: LocalRecognitionApi;
};

type CloudVoiceStatus = {
	available: boolean;
	provider: string | null;
	maxBytes: number;
	consentRequired: boolean;
	reason?: string;
};

export interface AiWorkspaceVoiceProps {
	text?: string;
	onInsertTranscript?: (text: string) => void;
	onDraftFieldBreaking?: (text: string) => void;
	allowCloudDictation?: boolean;
	allowSpeech?: boolean;
	onVoiceAttempt?: () => void;
	locale?: "ar" | "en";
	enabled?: boolean;
}

export const AiWorkspaceVoice: React.FC<AiWorkspaceVoiceProps> = ({
	text = "",
	onInsertTranscript,
	onDraftFieldBreaking,
	allowCloudDictation = true,
	allowSpeech = true,
	onVoiceAttempt,
	locale = "ar",
	enabled = true,
}) => {
	const [voice, setVoice] = useState<SpeechSynthesisVoice | null>(null);
	const [recognitionAvailable, setRecognitionAvailable] = useState<
		boolean | null
	>(null);
	const [listening, setListening] = useState(false);
	const [speaking, setSpeaking] = useState(false);
	const [transcript, setTranscript] = useState("");
	const [status, setStatus] = useState("");
	const [statusTone, setStatusTone] = useState<"info" | "error">("info");
	const [cloudStatus, setCloudStatus] = useState<CloudVoiceStatus | null>(null);
	const [cloudCheck, setCloudCheck] = useState<
		"idle" | "loading" | "ready" | "unsupported" | "error"
	>("idle");
	const [cloudConsent, setCloudConsent] = useState(false);
	const [cloudRecording, setCloudRecording] = useState(false);
	const [secondsLeft, setSecondsLeft] = useState(60);
	useEffect(() => {
		if (!cloudRecording) return;
		const end = Date.now() + 60_000;
		const tick = window.setInterval(
			() => setSecondsLeft(Math.max(0, Math.ceil((end - Date.now()) / 1000))),
			1000,
		);
		return () => window.clearInterval(tick);
	}, [cloudRecording]);
	const [transcribing, setTranscribing] = useState(false);
	const recognitionRef = useRef<LocalRecognition | null>(null);
	const recorderRef = useRef<MediaRecorder | null>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const chunksRef = useRef<Blob[]>([]);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const transcribeAbortRef = useRef<AbortController | null>(null);
	const language = localeTag(locale);
	const showStatus = (message: string, tone: "info" | "error" = "info") => {
		setStatusTone(tone);
		setStatus(message);
	};

	useEffect(() => {
		if (!enabled || typeof window === "undefined") return;
		const speechWindow = window as SpeechWindow;
		const synthesis = speechWindow.speechSynthesis;
		const refreshVoice = () => {
			const voices = synthesis?.getVoices() ?? [];
			setVoice(allowSpeech ? findLocalVoice(voices, locale) : null);
		};
		refreshVoice();
		synthesis?.addEventListener?.("voiceschanged", refreshVoice);
		const recognitionApi =
			speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
		let disposed = false;
		const statusAbort = new AbortController();
		// Probe the installed language pack only when local dictation is requested.
		setRecognitionAvailable(typeof recognitionApi?.available === "function");
		if (allowCloudDictation) {
			if (
				!window.isSecureContext ||
				typeof MediaRecorder === "undefined" ||
				!navigator.mediaDevices?.getUserMedia
			) {
				setCloudStatus(null);
				setCloudCheck("unsupported");
			} else {
				setCloudCheck("loading");
				void apiFetch<{ success: boolean; data: CloudVoiceStatus }>(
					"/api/v1/ai/voice/status",
					{ signal: statusAbort.signal },
				)
					.then(({ data }) => {
						if (!disposed) {
							setCloudStatus(data);
							setCloudCheck("ready");
						}
					})
					.catch(() => {
						if (!disposed) {
							setCloudStatus(null);
							setCloudCheck("error");
						}
					});
			}
		} else {
			setCloudStatus(null);
			setCloudCheck("idle");
		}
		return () => {
			disposed = true;
			statusAbort.abort();
			transcribeAbortRef.current?.abort();
			transcribeAbortRef.current = null;
			synthesis?.removeEventListener?.("voiceschanged", refreshVoice);
			synthesis?.cancel();
			recognitionRef.current?.abort?.();
			recognitionRef.current = null;
			if (timerRef.current) clearTimeout(timerRef.current);
			timerRef.current = null;
			if (recorderRef.current) {
				recorderRef.current.ondataavailable = null;
				recorderRef.current.onstop = null;
				recorderRef.current.onerror = null;
				if (recorderRef.current.state !== "inactive") {
					try {
						recorderRef.current.stop();
					} catch {
						/* ignore cleanup stop error */
					}
				}
			}
			recorderRef.current = null;
			chunksRef.current = [];
			streamRef.current?.getTracks().forEach((track) => track.stop());
			streamRef.current = null;
		};
	}, [allowCloudDictation, allowSpeech, enabled, language, locale]);

	if (!enabled) return null;
	const canSpeak = Boolean(
		voice &&
			text.trim() &&
			typeof window !== "undefined" &&
			window.speechSynthesis,
	);
	const canListen = recognitionAvailable === true;
	const canCloudDictation = allowCloudDictation && cloudStatus?.available === true;
	const unavailableReason =
		typeof window !== "undefined" && !window.isSecureContext
			? "يتطلب الإملاء الصوتي فتح مدار عبر HTTPS."
			: cloudStatus?.reason
				? cloudStatus.reason
				: cloudCheck === "error"
					? "تعذّر التحقق من خدمة الإملاء السحابي على الخادم."
					: cloudCheck === "unsupported"
						? "متصفحك لا يدعم تسجيل الصوت للإملاء السحابي، ولا تتوفر حزمة لغة محلية."
						: "يتطلب الصوت حزمة لغة محلية يدعمها متصفحك.";
	if (
		!canSpeak &&
		!canListen &&
		!canCloudDictation &&
		(recognitionAvailable === null || cloudCheck === "loading") &&
		!voice
	) {
		return (
			<span className="text-xs text-slate-600" role="status">
				جارٍ التحقق من إمكانات الصوت…
			</span>
		);
	}
	if (
		!canSpeak &&
		!canListen &&
		!canCloudDictation &&
		recognitionAvailable === false &&
		cloudCheck !== "loading"
	)
		return (
			<p className="m-0 text-xs text-slate-600" role="status">
				{unavailableReason}
			</p>
		);

	const speak = () => {
		if (!allowSpeech || !voice || !text.trim() || typeof window === "undefined") return;
		const synthesis = window.speechSynthesis;
		if (!synthesis || typeof SpeechSynthesisUtterance === "undefined") return;
		synthesis.cancel();
		const utterance = new SpeechSynthesisUtterance(text.trim());
		utterance.voice = voice;
		utterance.lang = voice.lang;
		utterance.onstart = () => {
			setSpeaking(true);
			showStatus("جارٍ قراءة النص بصوت محلي.");
		};
		utterance.onend = () => {
			setSpeaking(false);
			showStatus("انتهت القراءة.");
		};
		utterance.onerror = () => {
			setSpeaking(false);
			showStatus("تعذّرت القراءة بالصوت المحلي.", "error");
		};
		synthesis.speak(utterance);
	};

	const stopSpeech = () => {
		window.speechSynthesis?.cancel();
		setSpeaking(false);
		showStatus("أُوقفت القراءة.");
	};

	const startRecognition = async () => {
		if (listening || typeof window === "undefined") return;
		showStatus("جارٍ التحقق من حزمة اللغة المحلية.");
		const speechWindow = window as SpeechWindow;
		const api =
			speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
		if (!(await hasInstalledLocalRecognition(api, language)) || !api) {
			setRecognitionAvailable(false);
			showStatus(
				"الإملاء المحلي غير متاح لهذه اللغة على هذا الجهاز؛ لم يبدأ استخدام الميكروفون.",
				"error",
			);
			return;
		}
		try {
			const recognition = new api();
			recognition.lang = language;
			recognition.processLocally = true;
			if (recognition.processLocally !== true) {
				showStatus(
					"تعذّر ضمان المعالجة على الجهاز؛ لم يبدأ استخدام الميكروفون.",
					"error",
				);
				return;
			}
			// A field dispatch must never append both an interim hypothesis and its final text.
			recognition.interimResults = !onDraftFieldBreaking;
			recognition.continuous = false;
			recognition.onresult = (event) => {
				let next = "";
				for (
					let index = event.resultIndex;
					index < event.results.length;
					index += 1
				) {
					if (onDraftFieldBreaking && event.results[index]?.isFinal === false) continue;
					next += event.results[index]?.[0]?.transcript ?? "";
				}
				if (next)
					setTranscript((current) =>
						`${current}${current && !current.endsWith(" ") ? " " : ""}${next}`.trim(),
					);
			};
			recognition.onerror = (event) => {
				setListening(false);
				const messages: Record<string, string> = {
					"not-allowed":
						"لم يُسمح باستخدام الميكروفون. راجع إذن المتصفح ثم أعد المحاولة.",
					"service-not-allowed":
						"رفض المتصفح خدمة الإملاء المحلي؛ لم تُرسل بيانات إلى خدمة خارجية.",
					"audio-capture": "تعذّر الوصول إلى الميكروفون.",
					"language-not-supported": "حزمة الإملاء المحلي لهذه اللغة غير متاحة.",
				};
				showStatus(
					messages[event.error ?? ""] ?? "تعذّر بدء الإملاء المحلي.",
					"error",
				);
			};
			recognition.onend = () => {
				setListening(false);
				setStatusTone("info");
				setStatus((current) => current || "انتهى الاستماع.");
				recognitionRef.current = null;
			};
			recognitionRef.current = recognition;
			showStatus("بانتظار إذن الميكروفون لبدء الإملاء المحلي.");
			setListening(true);
			recognition.start();
			showStatus("يستمع على الجهاز. يمكنك إيقافه في أي وقت.");
		} catch {
			setListening(false);
			showStatus("تعذّر بدء الإملاء المحلي. تحقق من إذن الميكروفون.", "error");
		}
	};

	const stopRecognition = () => {
		recognitionRef.current?.stop();
		setListening(false);
		showStatus("جارٍ إيقاف الاستماع.");
	};

	const stopCloudDictation = () => {
		if (timerRef.current) clearTimeout(timerRef.current);
		timerRef.current = null;
		if (recorderRef.current && recorderRef.current.state !== "inactive") {
			recorderRef.current.stop();
		}
		setCloudRecording(false);
	};

	const startCloudDictation = async () => {
		if (
			!cloudStatus?.available ||
			cloudRecording ||
			transcribing ||
			typeof window === "undefined" ||
			typeof MediaRecorder === "undefined"
		) {
			return;
		}
		if (cloudStatus.consentRequired && !cloudConsent) {
			showStatus("أكّد موافقتك على إرسال التسجيل الصوتي أولًا.", "error");
			return;
		}
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			streamRef.current = stream;
			const preferredMime =
				[
					"audio/webm;codecs=opus",
					"audio/webm",
					"audio/ogg;codecs=opus",
					"audio/ogg",
					"audio/mp4;codecs=mp4a.40.2",
					"audio/mp4",
				].find((mime) =>
					typeof MediaRecorder.isTypeSupported === "function"
						? MediaRecorder.isTypeSupported(mime)
						: false,
				) ?? "";
			const recorder = preferredMime
				? new MediaRecorder(stream, { mimeType: preferredMime })
				: new MediaRecorder(stream);
			chunksRef.current = [];
			recorder.ondataavailable = (event) => {
				if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
			};
			recorder.onerror = () => {
				if (timerRef.current) clearTimeout(timerRef.current);
				timerRef.current = null;
				stream.getTracks().forEach((track) => track.stop());
				streamRef.current = null;
				recorderRef.current = null;
				chunksRef.current = [];
				setCloudRecording(false);
				showStatus(
					"توقف التسجيل الصوتي بسبب خطأ في المتصفح. أعد المحاولة.",
					"error",
				);
			};
			recorder.onstop = () => {
				stream.getTracks().forEach((track) => track.stop());
				streamRef.current = null;
				recorderRef.current = null;
				setCloudRecording(false);
				const rawMime =
					preferredMime ||
					recorder.mimeType ||
					chunksRef.current.find((chunk) => chunk.type)?.type ||
					"audio/webm";
				const baseMime = rawMime.split(";")[0]!.trim().toLowerCase();
				const finalMime =
					baseMime === "video/webm"
						? "audio/webm"
						: baseMime === "video/mp4"
							? "audio/mp4"
							: baseMime === "video/ogg"
								? "audio/ogg"
								: baseMime;
				const audioBlob = new Blob(chunksRef.current, { type: finalMime });
				chunksRef.current = [];
				if (!audioBlob.size) {
					showStatus("لم يُلتقط صوت كافٍ للتفريغ.", "error");
					return;
				}
				if (audioBlob.size > cloudStatus.maxBytes) {
					showStatus(
						"يتجاوز التسجيل الصوتي الحد الأقصى المسموح (5 ميجابايت).",
						"error",
					);
					return;
				}
				transcribeAbortRef.current?.abort();
				const abort = new AbortController();
				transcribeAbortRef.current = abort;
				setTranscribing(true);
				showStatus("جارٍ تفريغ التسجيل الصوتي للمراجعة…");
				void apiFetch<{
					success?: boolean;
					data?: { text?: string };
				}>("/api/v1/ai/voice/transcribe", {
					method: "POST",
					headers: {
						"Content-Type": finalMime,
						"X-Voice-Mime": finalMime,
						"X-Voice-Language": locale,
						"X-Voice-Consent": String(cloudConsent),
					},
					body: audioBlob,
					signal: abort.signal,
				})
					.then((payload) => {
						const spoken = payload.data?.text?.trim();
						if (!spoken) {
							throw new Error("تعذّر تفريغ التسجيل الصوتي.");
						}
						setTranscript((current) =>
							`${current}${current && !current.endsWith(" ") ? " " : ""}${spoken}`.trim(),
						);
						showStatus("تم التفريغ. راجع النص قبل إدراجه.");
					})
					.catch((failure: unknown) => {
						if (
							abort.signal.aborted ||
							(failure instanceof DOMException && failure.name === "AbortError")
						) {
							return;
						}
						showStatus(
							failure instanceof Error
								? failure.message
								: "تعذّر تفريغ التسجيل الصوتي.",
							"error",
						);
					})
					.finally(() => {
						onVoiceAttempt?.();
						if (transcribeAbortRef.current === abort) {
							transcribeAbortRef.current = null;
						}
						setTranscribing(false);
					});
			};
			recorderRef.current = recorder;
			setSecondsLeft(60);
			setCloudRecording(true);
			showStatus("جارٍ التسجيل الصوتي. اضغط إيقاف التسجيل عند الانتهاء.");
			recorder.start();
			timerRef.current = setTimeout(() => stopCloudDictation(), 60_000);
		} catch (failure: unknown) {
			streamRef.current?.getTracks().forEach((track) => track.stop());
			streamRef.current = null;
			recorderRef.current = null;
			chunksRef.current = [];
			setCloudRecording(false);
			const errName = (failure as { name?: string } | null)?.name;
			const msg =
				errName === "NotAllowedError" || errName === "PermissionDeniedError"
					? "لم يُسمح باستخدام الميكروفون. اسمح به من إعدادات الموقع ثم أعد المحاولة."
					: errName === "NotFoundError" || errName === "DevicesNotFoundError"
						? "لم يُعثر على ميكروفون متصل بهذا الجهاز."
						: errName === "NotReadableError"
							? "الميكروفون مستخدم حاليًا في تطبيق آخر."
							: "تعذّر بدء تسجيل الميكروفون.";
			showStatus(msg, "error");
		}
	};

	return (
		<div
			className="flex flex-wrap items-center gap-2"
			dir="rtl"
			aria-label="أدوات الصوت والإملاء"
		>
			{voice &&
				(speaking ? (
					<button
						type="button"
						className="min-h-11 min-w-11 rounded-md border border-slate-300 px-3 text-sm"
						onClick={stopSpeech}
						aria-label="إيقاف القراءة"
						title="إيقاف القراءة"
					>
						<Square size={16} aria-hidden="true" /> إيقاف القراءة
					</button>
				) : (
					<button
						type="button"
						className="min-h-11 min-w-11 rounded-md border border-slate-300 px-3 text-sm disabled:opacity-50"
						onClick={speak}
						disabled={!canSpeak}
						aria-label="قراءة النص بصوت الجهاز"
						title={`صوت محلي · ${voice.lang}`}
					>
						<Volume2 size={16} aria-hidden="true" /> قراءة النص
					</button>
				))}
			{canListen &&
				(listening ? (
					<button
						type="button"
						className="min-h-11 min-w-11 rounded-md border border-rose-300 px-3 text-sm"
						onClick={stopRecognition}
						aria-label="إيقاف الإملاء المحلي"
						title="إيقاف الإملاء المحلي"
					>
						<Square size={16} aria-hidden="true" /> إيقاف الإملاء
					</button>
				) : (
					<button
						type="button"
						className="min-h-11 min-w-11 rounded-md border border-slate-300 px-3 text-sm"
						onClick={() => void startRecognition()}
						aria-label="بدء الإملاء على الجهاز"
						title="يبدأ بعد ضغطك وبعد التحقق من حزمة اللغة"
					>
						<Mic size={16} aria-hidden="true" /> إملاء محلي
					</button>
				))}
			{canCloudDictation && (
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-xs">تفريغ التسجيل على الخادم · {aiAttemptPoints("VOICE_TRANSCRIBE")} نقاط لكل مقطع</span>
					{cloudStatus?.consentRequired && (
						<label className="flex min-h-11 cursor-pointer items-center gap-1.5 text-xs text-slate-700">
							<input
								type="checkbox"
								checked={cloudConsent}
								onChange={(e) => setCloudConsent(e.target.checked)}
							/>
							أوافق على إرسال الصوت للتفريغ ({cloudStatus.provider})
						</label>
					)}
					{cloudRecording && <span className="tabular-nums text-xs">
						متبقٍ {secondsLeft} ث
						<span role="status">{secondsLeft <= 10 ? " · سيتوقف التسجيل قريبًا. يمكنك متابعة الإملاء بمقطع جديد." : ""}</span>
					</span>}
					{cloudRecording ? (
						<button
							type="button"
							className="min-h-11 min-w-11 rounded-md border border-rose-400 bg-rose-50 px-3 text-sm font-semibold text-rose-800"
							onClick={stopCloudDictation}
							aria-label="إيقاف التسجيل السحابي"
						>
							<Square size={16} aria-hidden="true" /> إيقاف التسجيل
						</button>
					) : (
						<button
							type="button"
							className="min-h-11 min-w-11 rounded-md border border-slate-300 bg-white px-3 text-sm disabled:opacity-50"
							disabled={
								transcribing ||
								(cloudStatus?.consentRequired === true && !cloudConsent)
							}
							onClick={() => void startCloudDictation()}
							aria-label={transcript ? "متابعة الإملاء السحابي بمقطع جديد" : "إملاء سحابي"}
						>
							<Mic size={16} aria-hidden="true" />{" "}
							{transcribing ? "جارٍ التفريغ…" : transcript ? "متابعة بمقطع جديد" : "إملاء سحابي"}
						</button>
					)}
				</div>
			)}
			{transcript && (
				<div className="basis-full rounded-md border border-slate-200 bg-white p-2 text-sm">
					<p className="m-0 whitespace-pre-wrap break-words" dir="auto">
						<bdi>{transcript}</bdi>
					</p>
					<div className="mt-2 flex flex-wrap gap-2">
						{onInsertTranscript && (
							<button
								type="button"
								className="min-h-11 rounded-md border border-slate-300 px-3"
								onClick={() => onInsertTranscript(transcript)}
							>
								إدراج النص
							</button>
						)}
						{onDraftFieldBreaking && (
							<button
								type="button"
								className="min-h-11 rounded-md border border-blue-300 bg-blue-50 px-3 font-semibold text-blue-800"
								onClick={() => onDraftFieldBreaking(transcript)}
							>
								إدراج في العاجل
							</button>
						)}
						<button
							type="button"
							className="min-h-11 rounded-md border border-slate-300 px-3"
							onClick={() => setTranscript("")}
						>
							مسح التفريغ
						</button>
					</div>
				</div>
			)}
			{!canListen && !canCloudDictation && recognitionAvailable === false && cloudCheck !== "loading" && (
				<span className="text-xs text-slate-600">
					{unavailableReason}
				</span>
			)}
			{status && (
				<p
					role={statusTone === "error" ? "alert" : "status"}
					aria-live={statusTone === "error" ? "assertive" : "polite"}
					className={`basis-full m-0 text-xs ${statusTone === "error" ? "font-medium text-rose-700" : "text-slate-600"}`}
				>
					{status}
				</p>
			)}
		</div>
	);
};

export default AiWorkspaceVoice;
