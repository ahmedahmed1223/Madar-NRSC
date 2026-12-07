import { Eye, EyeOff } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useFormDraft } from "../../hooks/useFormDraft";
import { announcementsApi } from "../../services/announcements";
import { apiService } from "../../services/api";
import { confirmDialog } from "../../services/dialogs";
import { notify } from "../../services/notify";
import type { AnnouncementAudience } from "../../shared/announcements";
import { fromLocalInputValue } from "../../shared/dates";
import { departmentOptionLabel, departmentsOf } from "../../shared/departments";
import { stationsOf } from "../../shared/stations";
import { FormPage } from "../common/FormPage";
import { RichTextEditor } from "../editor/RichTextEditor";
import { AnnouncementBody } from "./AnnouncementBody";

interface DraftValue {
	title: string;
	body: string;
	bodyHtml: string;
	expiresAt: string;
	audience: AnnouncementAudience;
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
		if (value.audience.kind !== "all" && value.audience.ids.length === 0) {
			setError("اختر محطة واحدة على الأقل أو قسمًا واحدًا على الأقل.");
			return;
		}
		setSaving(true);
		setError("");
		try {
			const audience = value.audience.kind === "all"
				? "جميع مستخدمي مدار"
				: targets.filter(target => value.audience.ids.includes(target.id)).map(target => target.name).join("، ");
			const confirmed = await confirmDialog({
				title: "تأكيد نشر التعميم",
				message: `سيظهر التعميم للجمهور التالي: ${audience}. يتضمن طلب تأكيد الاطلاع.`,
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
	const targets =
		value.audience.kind === "stations"
			? stationOptions
			: value.audience.kind === "departments"
				? departmentOptions.map((option) => ({
						id: option.id,
						name: option.label,
					}))
				: [];
	return (
		<FormPage
			isOpen={open}
			onClose={() => (saving ? false : draft.close(onClose))}
			title="تعميم إداري جديد"
			subtitle="يظهر للجمهور المختار فور وصوله، ويُسجل تأكيد الاطلاع باسم كل مستخدم."
			draft={draft}
		>
			<form onSubmit={publish} className="mx-auto max-w-3xl space-y-5">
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
							label="نص التعميم" inputLabel="نص التعميم"
							sourceLabel="شيفرة HTML لنص التعميم"
							placeholder="اكتب نص التعميم. يمكنك تنسيق الفقرات وإضافة صورة أو رابط."
							minHeight="220px"
						/>
						<p className="mt-2 text-xs tabular-nums text-slate-500">
							{plainBody.length.toLocaleString()} / 10,000 حرف
						</p>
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
						</section>
					)}
					<label className="block text-sm font-semibold text-slate-700">
						تاريخ انتهاء الصلاحية (اختياري)
						<input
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
					<p className="text-xs text-slate-500">
						توقيت المحطة: {timezone || "التوقيت المعتمد"}. يبقى التعميم في السجل
						بعد انتهاء ظهوره المنبثق.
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
