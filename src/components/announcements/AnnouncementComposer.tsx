import { GregorianDateField } from '../common/GregorianDateReadback';
import { Eye, EyeOff, Plus, X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useFormDraft } from "../../hooks/useFormDraft";
import { announcementsApi } from "../../services/announcements";
import { apiService } from "../../services/api";
import { confirmDialog } from "../../services/dialogs";
import { notify } from "../../services/notify";
import {
	type AnnouncementAudience,
	type AnnouncementInteractionSpec,
	interactionLabels,
} from "../../shared/announcements";
import { fromLocalInputValue, toLocalInputValue } from "../../shared/dates";
import { departmentOptionLabel, departmentsOf } from "../../shared/departments";
import { stationsOf } from "../../shared/stations";
import { FormPage } from "../common/FormPage";
import { RichTextEditor } from "../editor/RichTextEditor";
import { AnnouncementBody } from "./AnnouncementBody";
import { AnnouncementQuestion } from "./AnnouncementInteraction";

interface DraftValue {
	title: string;
	body: string;
	bodyHtml: string;
	expiresAt: string;
	audience: AnnouncementAudience;
	presentation?: "popup" | "inbox";
	kind?: AnnouncementInteractionSpec["kind"] | "";
	question?: string;
	options?: string[];
}
const initialDraft: DraftValue = {
	title: "",
	body: "",
	bodyHtml: "",
	expiresAt: "",
	audience: { kind: "all", ids: [] },
};

function textFromHtml(html: string): string {
	const document = new DOMParser().parseFromString(html, "text/html");
	return (document.body.textContent || "")
		.replace(/\u00a0/g, " ")
		.replace(/[ \t]+\n/g, "\n")
		.trim();
}

export function AnnouncementComposer({
	userId,
	open,
	onClose,
	onPublished,
}: {
	userId: string;
	open: boolean;
	onClose: () => void;
	onPublished: () => void;
}) {
	const [value, setValue] = useState<DraftValue>(initialDraft);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const [preview, setPreview] = useState(false);
	const settings = apiService.getSettings();
	const stations = stationsOf(settings);
	const qualifiedStations = stations.map((station) => ({
		...station,
		name:
			station.name +
			(stations.some(
				(other) =>
					other.id !== station.id &&
					other.name.trim().normalize("NFC").toLocaleLowerCase() ===
						station.name.trim().normalize("NFC").toLocaleLowerCase(),
			)
				? ` [${station.id}]`
				: ""),
	}));
	const departments = departmentsOf(settings).filter(
		(department) => !department.archived,
	);
	const draft = useFormDraft<DraftValue>(
		`announcement:${userId}:new`,
		open,
		value,
		setValue,
		["bodyHtml", "audience"],
	);
	const timezone = settings.defaultTimezone;
	const plainBody = value.bodyHtml ? textFromHtml(value.bodyHtml) : value.body;
	const presentation = value.presentation ?? "popup";
	const options = value.options ?? ["", ""];
	const interaction: AnnouncementInteractionSpec | undefined = value.kind
		? {
				kind: value.kind,
				question: value.question?.trim() ?? "",
				...(value.kind === "poll"
					? { options: options.map((option) => option.trim()) }
					: {}),
			}
		: undefined;
	const ticker = "قد يظهر العنوان في شريط المتابعة حسب صلاحيات المستلم وإعداداته.";
	const delivery =
		presentation === "popup"
			? "نافذة منبثقة تتطلب تأكيد الاطلاع"
			: "إشعار فقط مع حفظ التعميم في القائمة";
	const staff = apiService.getUsers();
	const departmentOptions = departments.map((department) => ({
		id: department.id,
		label: departmentOptionLabel(
			department,
			departments,
			qualifiedStations,
			staff,
		),
	}));
	const stationOptions = qualifiedStations.map((station) => ({
		id: station.id,
		name: station.name,
	}));
	const setAudience = (kind: AnnouncementAudience["kind"]) =>
		setValue((current) => ({ ...current, audience: { kind, ids: [] } }));
	const toggleId = (id: string) =>
		setValue((current) => ({
			...current,
			audience: {
				...current.audience,
				ids: current.audience.ids.includes(id)
					? current.audience.ids.filter((value) => value !== id)
					: [...current.audience.ids, id],
			},
		}));
	const targets =
		value.audience.kind === "stations"
			? stationOptions
			: value.audience.kind === "departments"
				? departmentOptions.map((option) => ({ id: option.id, name: option.label }))
				: [];
	const audience = value.audience.kind === "all"
		? "جميع مستخدمي مدار"
		: targets.filter((target) => value.audience.ids.includes(target.id))
			.map((target) => target.name).join("، ");
	const duration = value.expiresAt
		? `من النشر حتى ${value.expiresAt.replace("T", " ")} · ${timezone || "توقيت المحطة"}`
		: "من النشر دون موعد انتهاء";
	const publish = async (event: FormEvent) => {
		event.preventDefault();
		if (saving) return;
		const expiry = value.expiresAt
			? fromLocalInputValue(value.expiresAt, timezone)
			: undefined;
		if (value.expiresAt && (!expiry || Date.parse(expiry) <= Date.now())) {
			setError("اختر موعد انتهاء لاحقًا بتوقيت المحطة.");
			return;
		}
		if (!plainBody.trim()) {
			setError("أدخل نص التعميم قبل النشر.");
			return;
		}
		if (interaction && !interaction.question) {
			setError("اكتب سؤال التفاعل أو المطلوب من المستلمين.");
			return;
		}
		if (interaction?.options) {
			const choices = interaction.options;
			if (
				choices.length < 2 ||
				choices.length > 8 ||
				choices.some((option) => !option || option.length > 100) ||
				new Set(
					choices.map((option) => option.normalize("NFC").toLocaleLowerCase()),
				).size !== choices.length
			) {
				setError(
					"أدخل من خيارين إلى ثمانية خيارات مختلفة، واحذف الحقول الفارغة.",
				);
				return;
			}
		}
		if (value.audience.kind !== "all" && value.audience.ids.length === 0) {
			setError("اختر محطة واحدة على الأقل أو قسمًا واحدًا على الأقل.");
			return;
		}
		setSaving(true);
		setError("");
		try {
			const confirmed = await confirmDialog({
				title: "تأكيد نشر التعميم",
				message: `سيظهر التعميم للجمهور التالي · ${audience}. ${delivery}. ${duration}. ${ticker}${interaction ? " يتضمن " + interactionLabels[interaction.kind] + " بإجابات مسمّاة." : ""}`,
				confirmLabel: "تأكيد النشر",
				cancelLabel: "العودة للتحرير",
				focusCancel: true,
			});
			if (!confirmed) return;
			await announcementsApi.publish({
				title: value.title,
				body: plainBody,
				...(value.bodyHtml ? { bodyHtml: value.bodyHtml } : {}),
				audience: value.audience,
				presentation,
				...(interaction ? { interaction } : {}),
				...(expiry ? { expiresAt: expiry } : {}),
			});
			draft.clearDraft();
			setValue(initialDraft);
			notify({
				type: "success",
				message: "نُشر التعميم وأُرسل إلى الجمهور المحدد.",
			});
			onClose();
			onPublished();
		} catch (failure) {
			setError(
				failure instanceof Error
					? failure.message
					: "تعذر نشر التعميم. بقيت المدخلات محفوظة لإعادة المحاولة.",
			);
		} finally {
			setSaving(false);
		}
	};
	return (
		<FormPage
			isOpen={open}
			onClose={() => (saving ? false : draft.close(onClose))}
			title="تعميم إداري جديد"
			subtitle="حدّد المستلمين وطريقة الظهور، وأضف سؤالًا إذا أردت جمع إجاباتهم."
			draft={draft}
		>
			<form onSubmit={publish} className="midone-announcement-editor mx-auto max-w-3xl space-y-5">
				<fieldset disabled={saving} className="space-y-5 disabled:opacity-70">
					<label className="block text-sm font-semibold text-slate-700">
						العنوان
						<input
							required
							maxLength={180}
							value={value.title}
							onChange={(event) =>
								setValue((current) => ({
									...current,
									title: event.target.value,
								}))
							}
							className="mt-2 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3"
						/>
					</label>
					<fieldset className="space-y-3">
						<legend className="text-sm font-semibold text-slate-700">
							الجمهور المستهدف
						</legend>
						<div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
							<label className="inline-flex min-h-11 items-center gap-2">
								<input
									type="radio"
									name="announcement-audience"
									checked={value.audience.kind === "all"}
									onChange={() => setAudience("all")}
								/>{" "}
								كل المستخدمين النشطين
							</label>
							<label className="inline-flex min-h-11 items-center gap-2">
								<input
									type="radio"
									name="announcement-audience"
									checked={value.audience.kind === "stations"}
									onChange={() => setAudience("stations")}
								/>{" "}
								محطات محددة
							</label>
							<label className="inline-flex min-h-11 items-center gap-2">
								<input
									type="radio"
									name="announcement-audience"
									checked={value.audience.kind === "departments"}
									onChange={() => setAudience("departments")}
								/>{" "}
								أقسام محددة
							</label>
						</div>
						{value.audience.kind !== "all" && (
							<div className="max-h-52 space-y-1 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-2">
								{targets.map((target) => (
									<label
										key={target.id}
										className="flex min-h-11 items-center gap-3 rounded-md px-2 text-sm text-slate-800 hover:bg-white"
									>
										<input
											type="checkbox"
											checked={value.audience.ids.includes(target.id)}
											onChange={() => toggleId(target.id)}
											className="size-4 accent-blue-700"
										/>
										<span>{target.name}</span>
									</label>
								))}
							</div>
						)}
						<p className="text-xs text-slate-500">
							تُحفظ قائمة المستلمين وقت النشر حتى تبقى المتابعة دقيقة عند تعديل
							عضوية المستخدمين.
						</p>
					</fieldset>
					<div>
						<RichTextEditor
							value={value.bodyHtml || value.body}
							onChange={(html) =>
								setValue((current) => ({
									...current,
									bodyHtml: html,
									body: textFromHtml(html),
								}))
							}
							label="نص التعميم"
							inputLabel="نص التعميم"
							sourceLabel="شيفرة HTML لنص التعميم"
							placeholder="اكتب نص التعميم. يمكنك تنسيق الفقرات وإضافة صورة أو رابط."
							minHeight="220px"
						/>
						<p className="mt-2 text-xs tabular-nums text-slate-500">
							{plainBody.length.toLocaleString()} / 10,000 حرف
						</p>
					</div>
					<fieldset className="space-y-2 border-t border-slate-200 pt-3 text-sm">
						<legend className="pe-3 font-bold text-slate-900">
							طريقة الظهور
						</legend>
						<div className="flex flex-wrap gap-x-6 gap-y-1">
							{(["popup", "inbox"] as const).map((mode) => (
								<label
									key={mode}
									className="inline-flex min-h-11 cursor-pointer items-center gap-2"
								>
									<input
										type="radio"
										name="announcement-presentation"
										checked={presentation === mode}
										onChange={() =>
											setValue((current) => ({
												...current,
												presentation: mode,
											}))
										}
										className="size-4 accent-blue-700"
									/>
									{mode === "popup" ? "نافذة منبثقة" : "إشعار فقط"}
								</label>
							))}
						</div>
						<p className="text-xs leading-5 text-slate-600">
							{presentation === "popup"
								? "تظهر النافذة حتى يؤكد المستلم الاطلاع. يؤجَّل ظهورها أثناء البث والكتابة."
								: "يصل التعميم في الإشعارات وقائمة التعاميم دون مقاطعة العمل."}
							{" "}{ticker}
						</p>
					</fieldset>
					<div className="grid gap-3 text-sm">
						<label className="grid gap-1 font-semibold text-slate-800">
							نوع التفاعل
							<select
								className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 sm:max-w-xs"
								value={value.kind ?? ""}
								onChange={(event) =>
									setValue((current) => ({
										...current,
										kind: event.target.value as DraftValue["kind"],
									}))
								}
							>
								<option value="">بدون سؤال</option>
								{Object.entries(interactionLabels).map(([kind, label]) => (
									<option key={kind} value={kind}>
										{label}
									</option>
								))}
							</select>
						</label>
						{interaction && (
							<>
								<label className="grid gap-1 font-semibold text-slate-800">
									سؤال التفاعل
									<input
										required
										maxLength={240}
										value={value.question ?? ""}
										dir="auto"
										onChange={(event) =>
											setValue((current) => ({
												...current,
												question: event.target.value,
											}))
										}
										className="min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-3 font-normal"
									/>
								</label>
								{interaction.kind === "poll" && (
									<fieldset className="min-w-0 space-y-2">
										<legend className="text-slate-700">
											خيارات الاستبيان · يختار المستلم إجابة واحدة
										</legend>
										{options.map((option, index) => (
											<div key={index} className="flex items-center gap-2">
												<input
													aria-label={`الخيار ${index + 1}`}
													placeholder={`الخيار ${index + 1}`}
													required
													maxLength={100}
													value={option}
													dir="auto"
													className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3"
													onChange={(event) =>
														setValue((current) => ({
															...current,
															options: options.map((old, i) =>
																i === index ? event.target.value : old,
															),
														}))
													}
												/>
												{options.length > 2 && (
													<button
														type="button"
														aria-label={`حذف الخيار ${index + 1}`}
														onClick={() =>
															setValue((current) => ({
																...current,
																options: options.filter((_, i) => i !== index),
															}))
														}
														className="grid size-11 place-items-center rounded-lg text-slate-700 hover:bg-slate-100"
													>
														<X size={18} aria-hidden="true" />
													</button>
												)}
											</div>
										))}
										{options.length < 8 && (
											<button
												type="button"
												className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 font-semibold text-blue-800 hover:bg-blue-50"
												onClick={() =>
													setValue((current) => ({
														...current,
														options: [...options, ""],
													}))
												}
											>
												<Plus size={16} aria-hidden="true" /> إضافة خيار
											</button>
										)}
									</fieldset>
								)}
								<p className="text-xs leading-5 text-slate-600">
									الإجابة اختيارية. تظهر أسماء المجيبين وإجاباتهم لك ولمسؤول
									النظام فقط.
								</p>
							</>
						)}
					</div>
					<button
						type="button"
						aria-expanded={preview}
						onClick={() => setPreview((value) => !value)}
						className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700"
					>
						{preview ? <EyeOff size={16} /> : <Eye size={16} />}{" "}
						{preview ? "إخفاء المعاينة" : "معاينة التعميم"}
					</button>
					{preview && (
						<section
							aria-label="معاينة التعميم"
							className="rounded-lg border border-slate-200 bg-slate-50 p-4"
						>
							<h2 className="mb-3 text-base font-bold text-slate-900">
								{value.title || "عنوان التعميم"}
							</h2>
							<AnnouncementBody
								announcement={{ body: plainBody, bodyHtml: value.bodyHtml }}
							/>
							{interaction && <AnnouncementQuestion spec={interaction} />}
							<div className="mt-3 space-y-1 border-t border-slate-200 pt-3 text-xs leading-5 text-slate-700 wrap-anywhere">
								<p>الجمهور · {audience || "لم يُحدّد بعد"}</p>
								<p>مدة العرض · <bdi>{duration}</bdi></p>
								<p>{delivery}</p>
								<p>{ticker}</p>
							</div>
						</section>
					)}
					<label className="block text-sm font-semibold text-slate-700">
						تاريخ انتهاء الصلاحية (اختياري)
						<GregorianDateField
							type="datetime-local"
							value={value.expiresAt}
							onChange={(event) =>
								setValue((current) => ({
									...current,
									expiresAt: event.target.value,
								}))
							}
							className="mt-2 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 sm:w-auto"
						/>
					</label>
					<div className="flex flex-wrap gap-2">
						{[24, 72, 168, 0].map((hours) => (
							<button
								type="button"
								key={hours}
								className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm text-slate-800 hover:bg-slate-50"
								onClick={() =>
									setValue((current) => ({
										...current,
										expiresAt: hours
											? toLocalInputValue(
													new Date(Date.now() + hours * 3600000),
												)
											: "",
									}))
								}
							>
								{hours === 24
									? "بعد يوم"
									: hours === 72
										? "بعد 3 أيام"
										: hours
											? "بعد أسبوع"
											: "دون انتهاء"}
							</button>
						))}
					</div>
					<p className="text-xs text-slate-600">
						توقيت المحطة · {timezone || "التوقيت المعتمد"}. يبقى التعميم في
						السجل بعد انتهاء صلاحيته.
					</p>
					{error && (
						<p role="alert" className="text-sm text-rose-700">
							{error}
						</p>
					)}
					<div className="flex flex-wrap gap-2 border-t border-slate-200 pt-4">
						<button
							type="submit"
							className="min-h-11 rounded-lg bg-blue-600 px-5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50"
						>
							{saving
								? "جارٍ النشر…"
								: value.audience.kind === "all"
									? "نشر للجميع"
									: "نشر للجمهور المحدد"}
						</button>
						<button
							type="button"
							onClick={() => void draft.close(onClose)}
							className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm text-slate-700 hover:bg-slate-50"
						>
							إلغاء
						</button>
					</div>
				</fieldset>
			</form>
		</FormPage>
	);
}
