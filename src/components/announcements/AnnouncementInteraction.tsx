import { Check, Send } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useUnsavedChangesGuard } from "../../hooks/useUnsavedChangesGuard";
import { announcementsApi } from "../../services/announcements";
import {
	type AnnouncementInteractionSpec,
	type AnnouncementRecord,
	type AnnouncementResponse,
	announcementExpired,
	formatAnnouncementDate,
	interactionLabels,
} from "../../shared/announcements";

export function AnnouncementQuestion({
	spec,
}: {
	spec: AnnouncementInteractionSpec;
}) {
	return (
		<div className="mt-4 space-y-2 border-t border-slate-200 pt-3 text-sm">
			<p className="font-bold text-slate-900 [overflow-wrap:anywhere]">
				{spec.question || interactionLabels[spec.kind]}
			</p>
			{spec.kind === "poll" && (
				<ol className="list-decimal space-y-1 ps-5 text-slate-700 [overflow-wrap:anywhere]">
					{spec.options?.map((option, i) => (
						<li key={i}>{option || `الخيار ${i + 1}`}</li>
					))}
				</ol>
			)}
		</div>
	);
}

export function AnnouncementInteraction({
	announcement,
	onSaved,
	onDirtyChange,
}: {
	announcement: AnnouncementRecord;
	onSaved: (response: AnnouncementResponse) => void;
	onDirtyChange?: (dirty: boolean) => void;
}) {
	const name = useId();
	const [draft, setDraft] = useState<string>();
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const spec = announcement.interaction;
	const saved = announcement.response;
	const answer = draft ?? saved?.answer ?? "";
	const dirty = answer.trim() !== (saved?.answer ?? "");
	useUnsavedChangesGuard(dirty);
	useEffect(() => {
		onDirtyChange?.(dirty);
	}, [dirty, onDirtyChange]);
	if (!spec) return null;
	if (
		announcement.isRecipient === false ||
		announcement.archivedAt ||
		announcementExpired(announcement)
	) {
		return (
			<>
				<AnnouncementQuestion spec={spec} />
				{saved && (
					<p className="mt-2 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
						إجابتك السابقة · {saved.answer}
					</p>
				)}
			</>
		);
	}
	const submit = async () => {
		if (saving || !dirty || !answer.trim()) return;
		setError("");
		setSaving(true);
		try {
			const response = await announcementsApi.respond(
				announcement.id,
				spec.kind === "poll" ? answer : answer.trim(),
			);
			onSaved(response);
			setDraft(undefined);
		} catch (failure) {
			setError(
				failure instanceof Error
					? failure.message
					: "تعذّر حفظ إجابتك. أعد المحاولة.",
			);
		} finally {
			setSaving(false);
		}
	};
	return (
		<fieldset
			disabled={saving}
			className="mt-4 min-w-0 space-y-3 border-t border-slate-200 text-sm"
		>
			<legend className="max-w-full pe-3 font-semibold text-blue-800">
				{interactionLabels[spec.kind]}
			</legend>
			<p
				id={name}
				className="font-bold leading-6 text-slate-900 [overflow-wrap:anywhere]"
			>
				{spec.question}
			</p>
			{spec.kind === "poll" ? (
				<div role="radiogroup" aria-labelledby={name} className="grid gap-1.5">
					{spec.options?.map((option) => (
						<label
							key={option}
							className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 leading-6 focus-within:outline-2 focus-within:outline-blue-600 ${answer === option ? "border-blue-600 bg-blue-50 font-semibold text-blue-900" : "border-slate-200 text-slate-800 hover:bg-slate-50"}`}
						>
							<input
								type="radio"
								name={name}
								value={option}
								checked={answer === option}
								onChange={() => {
									setDraft(option);
									setError("");
								}}
								className="size-4 shrink-0 accent-blue-700"
							/>
							<span className="min-w-0 [overflow-wrap:anywhere]">{option}</span>
						</label>
					))}
				</div>
			) : (
				<label className="block font-semibold text-slate-700">
					إجابتك
					<textarea
						rows={3}
						maxLength={2000}
						value={answer}
						aria-describedby={name}
						dir="auto"
						onChange={(event) => {
							setDraft(event.target.value);
							setError("");
						}}
						className="mt-1 block min-h-24 w-full resize-y rounded-lg border border-slate-300 bg-white px-3 py-2 text-base font-normal leading-6 text-slate-900"
					/>
					<span
						aria-hidden="true"
						className="block text-end text-xs font-normal tabular-nums text-slate-600"
					>
						{answer.length} / 2000
					</span>
				</label>
			)}
			<p className="text-xs leading-5 text-slate-600">
				يرى ناشر التعميم ومسؤول النظام فقط إجابتك باسمك. يمكنك تعديلها بعد
				الإرسال. تأكيد الاطلاع مستقل عن الإجابة.
			</p>
			{error && (
				<p role="alert" className="text-sm text-rose-800">
					{error}
				</p>
			)}
			<div className="flex flex-wrap items-center gap-3">
				<button
					type="button"
					disabled={saving || !answer.trim() || !dirty}
					onClick={() => void submit()}
					className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:bg-slate-100 disabled:text-slate-600"
				>
					<Send size={16} aria-hidden="true" />
					{saving
						? "جارٍ حفظ الإجابة…"
						: saved
							? "تحديث الإجابة"
							: "إرسال الإجابة"}
				</button>
				{saved && !dirty && (
					<span
						role="status"
						className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800"
					>
						<Check size={16} aria-hidden="true" /> حُفظت إجابتك ·{" "}
						{formatAnnouncementDate(saved.respondedAt)}
					</span>
				)}
			</div>
		</fieldset>
	);
}
