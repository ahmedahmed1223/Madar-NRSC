import { Mic, Square, Volume2 } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../services/http";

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
};

export interface AiWorkspaceVoiceProps {
	text?: string;
	onInsertTranscript?: (text: string) => void;
	onDraftFieldBreaking?: (text: string) => void;
	allowCloudDictation?: boolean;
	locale?: "ar" | "en";
	enabled?: boolean;
}

export const AiWorkspaceVoice: React.FC<AiWorkspaceVoiceProps> = ({
	text = "",
	onInsertTranscript,
	onDraftFieldBreaking,
	allowCloudDictation = true,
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
	const [cloudStatus, setCloudStatus] = useState<CloudVoiceStatus | null>(null);
	const [cloudConsent, setCloudConsent] = useState(false);
	const [cloudRecording, setCloudRecording] = useState(false);
	const [secondsLeft, setSecondsLeft] = useState(60);
	useEffect(() => {
		if (!cloudRecording) return;
		const end = Date.now() + 60_000;
		const tick = window.setInterval(() => setSecondsLeft(Math.max(0, Math.ceil((end - Date.now()) / 1000))), 1000);
		return () => window.clearInterval(tick);
	}, [cloudRecording]);
	const [transcribing, setTranscribing] = useState(false);
	const recognitionRef = useRef<LocalRecognition | null>(null);
	const recorderRef = useRef<MediaRecorder | null>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const chunksRef = useRef<Blob[]>([]);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const language = localeTag(locale);

	useEffect(() => {
		if (!enabled || typeof window === "undefined") return;
		const speechWindow = window as SpeechWindow;
		const synthesis = speechWindow.speechSynthesis;
		const refreshVoice = () => {
			const voices = synthesis?.getVoices() ?? [];
			setVoice(findLocalVoice(voices, locale));
		};
		refreshVoice();
		synthesis?.addEventListener?.("voiceschanged", refreshVoice);
		const recognitionApi =
			speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
		let disposed = false;
		const statusAbort = new AbortController();
		setRecognitionAvailable(null);
		void hasInstalledLocalRecognition(recognitionApi, language).then(
			(available) => {
				if (!disposed) setRecognitionAvailable(available);
			},
		);
		if (
			allowCloudDictation &&
			typeof MediaRecorder !== "undefined" &&
			Boolean(navigator.mediaDevices?.getUserMedia)
		) {
			void apiFetch<{ success: boolean; data: CloudVoiceStatus }>(
				"/api/v1/ai/voice/status",
				{ signal: statusAbort.signal },
			)
				.then(({ data }) => {
					if (!disposed) setCloudStatus(data);
				})
				.catch(() => {
					if (!disposed) setCloudStatus(null);
				});
		} else {
			setCloudStatus(null);
		}
		return () => {
			disposed = true;
			statusAbort.abort();
			synthesis?.removeEventListener?.("voiceschanged", refreshVoice);
			synthesis?.cancel();
			recognitionRef.current?.abort?.();
			recognitionRef.current = null;
			if (timerRef.current) clearTimeout(timerRef.current);
			timerRef.current = null;
			if (recorderRef.current && recorderRef.current.state !== "inactive") {
				try {
					recorderRef.current.stop();
				} catch {
					/* ignore cleanup stop error */
				}
			}
			recorderRef.current = null;
			streamRef.current?.getTracks().forEach((track) => track.stop());
			streamRef.current = null;
		};
	}, [allowCloudDictation, enabled, language, locale]);

	if (!enabled) return null;
	const canSpeak = Boolean(
		voice &&
			text.trim() &&
			typeof window !== "undefined" &&
			window.speechSynthesis,
	);
	const canListen = recognitionAvailable === true;
	const canCloudDictation = allowCloudDictation && cloudStatus?.available === true;
	if (!canSpeak && !canListen && !canCloudDictation && recognitionAvailable === null && !voice) {
		return (
			<span className="sr-only" role="status">
				جارٍ التحقق من إمكانات الصوت.
			</span>
		);
	}
	if (!canSpeak && !canListen && !canCloudDictation && recognitionAvailable === false)
		return <p role="status">يتطلب الصوت حزمة لغة محلية يدعمها متصفحك.</p>;

	const speak = () => {
		if (!voice || !text.trim() || typeof window === "undefined") return;
		const synthesis = window.speechSynthesis;
		if (!synthesis || typeof SpeechSynthesisUtterance === "undefined") return;
		synthesis.cancel();
		const utterance = new SpeechSynthesisUtterance(text.trim());
		utterance.voice = voice;
		utterance.lang = voice.lang;
		utterance.onstart = () => {
			setSpeaking(true);
			setStatus("جارٍ قراءة النص بصوت محلي.");
		};
		utterance.onend = () => {
			setSpeaking(false);
			setStatus("انتهت القراءة.");
		};
		utterance.onerror = () => {
			setSpeaking(false);
			setStatus("تعذّرت القراءة بالصوت المحلي.");
		};
		synthesis.speak(utterance);
	};

	const stopSpeech = () => {
		window.speechSynthesis?.cancel();
		setSpeaking(false);
		setStatus("أُوقفت القراءة.");
	};

	const startRecognition = async () => {
		if (listening || typeof window === "undefined") return;
		setStatus("جارٍ التحقق من حزمة اللغة المحلية.");
		const speechWindow = window as SpeechWindow;
		const api =
			speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
		if (!(await hasInstalledLocalRecognition(api, language)) || !api) {
			setRecognitionAvailable(false);
			setStatus(
				"الإملاء المحلي غير متاح لهذه اللغة على هذا الجهاز؛ لم يبدأ استخدام الميكروفون.",
			);
			return;
		}
		try {
			const recognition = new api();
			recognition.lang = language;
			recognition.processLocally = true;
			if (recognition.processLocally !== true) {
				setStatus("تعذّر ضمان المعالجة على الجهاز؛ لم يبدأ استخدام الميكروفون.");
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
				setStatus(messages[event.error ?? ""] ?? "تعذّر بدء الإملاء المحلي.");
			};
			recognition.onend = () => {
				setListening(false);
				setStatus((current) => current || "انتهى الاستماع.");
				recognitionRef.current = null;
			};
			recognitionRef.current = recognition;
			setStatus("بانتظار إذن الميكروفون لبدء الإملاء المحلي.");
			setListening(true);
			recognition.start();
			setStatus("يستمع على الجهاز. يمكنك إيقافه في أي وقت.");
		} catch {
			setListening(false);
			setStatus("تعذّر بدء الإملاء المحلي. تحقق من إذن الميكروفون.");
		}
	};

	const stopRecognition = () => {
		recognitionRef.current?.stop();
		setListening(false);
		setStatus("جارٍ إيقاف الاستماع.");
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
			setStatus("أكّد موافقتك على إرسال التسجيل الصوتي أولًا.");
			return;
		}
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			streamRef.current = stream;
			const preferredMime =
				["audio/webm", "audio/ogg", "audio/mp4"].find((mime) =>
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
			recorder.onstop = () => {
				stream.getTracks().forEach((track) => track.stop());
				streamRef.current = null;
				recorderRef.current = null;
				setCloudRecording(false);
				const finalMime = (
					preferredMime ||
					recorder.mimeType ||
					"audio/webm"
				)
					.split(";")[0]!
					.trim()
					.toLowerCase();
				const audioBlob = new Blob(chunksRef.current, { type: finalMime });
				chunksRef.current = [];
				if (!audioBlob.size) {
					setStatus("لم يُلتقط صوت كافٍ للتفريغ.");
					return;
				}
				if (audioBlob.size > cloudStatus.maxBytes) {
					setStatus("يتجاوز التسجيل الصوتي الحد الأقصى المسموح (5 ميجابايت).");
					return;
				}
				setTranscribing(true);
				setStatus("جارٍ تفريغ التسجيل الصوتي للمراجعة…");
				void fetch("/api/v1/ai/voice/transcribe", {
					method: "POST",
					credentials: "same-origin",
					headers: {
						"X-NRCS-Client": "web",
						"Content-Type": finalMime,
						"X-Voice-Mime": finalMime,
						"X-Voice-Language": locale,
						"X-Voice-Consent": String(cloudConsent),
						"X-Voice-Request-Key": `${Date.now()}.${crypto.randomUUID()}`,
					},
					body: audioBlob,
				})
					.then(async (response) => {
						const payload = (await response.json()) as {
							success?: boolean;
							error?: string;
							data?: { text?: string };
						};
						if (!response.ok || !payload.data?.text) {
							throw new Error(payload.error || "تعذّر تفريغ التسجيل الصوتي.");
						}
						const spoken = payload.data.text.trim();
						if (spoken) {
							setTranscript((current) =>
								`${current}${current && !current.endsWith(" ") ? " " : ""}${spoken}`.trim(),
							);
							setStatus("تم التفريغ. راجع النص قبل إدراجه.");
						}
					})
					.catch((failure: unknown) => {
						setStatus(
							failure instanceof Error
								? failure.message
								: "تعذّر تفريغ التسجيل الصوتي.",
						);
					})
					.finally(() => {
						setTranscribing(false);
					});
			};
			recorderRef.current = recorder;
			setSecondsLeft(60);
			setCloudRecording(true);
			setStatus("جارٍ التسجيل الصوتي. اضغط إيقاف التسجيل عند الانتهاء.");
			recorder.start();
			timerRef.current = setTimeout(() => stopCloudDictation(), 60_000);
		} catch {
			setCloudRecording(false);
			setStatus("تعذّر بدء تسجيل الميكروفون.");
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
			{!canListen && !canCloudDictation && recognitionAvailable === false && (
				<span className="text-xs text-slate-600">
					الإملاء المحلي غير متاح لهذه اللغة على الجهاز.
				</span>
			)}
			<span className="sr-only" role="status" aria-live="polite">
				{status}
			</span>
		</div>
	);
};

export default AiWorkspaceVoice;
