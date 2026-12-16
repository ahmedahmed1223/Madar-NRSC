import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { FormSaveBar } from "../common/FormSaveBar";
import { useSettingsFormGuard } from "../../hooks/useSettingsFormGuard";
import { ApiError, apiFetch } from "../../services/http";

type Draft = {
	revision: number;
	stationId: string;
	connectionId: string;
	origin: string;
	state: "draft";
};
type Settings = {
	state: "draft_only";
	stations: { id: string; name: string }[];
	draft: Draft | null;
	receipts?: { latest: { batchId: string; at: string; accepted: number; duplicates: number; rejected: number;
		coverage?: { total: number; matched: number; remaining: number[]; reached: boolean } }; unmatched: number[] };
};
const base = "/api/v1/aq-tasks/settings";
const field =
	"min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:ring-2 focus-visible:ring-blue-600";
const secondary =
	"min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60";

export function AqTasksSettings() {
	const title = useId();
	const originHelp = useId();
	const work = useRef<AbortController | null>(null);
	const [settings, setSettings] = useState<Settings>();
	const [station, setStation] = useState("");
	const [connectionId, setConnection] = useState("");
	const [origin, setOrigin] = useState("");
	const [pending, setPending] = useState<"load" | "save">();
	const [error, setError] = useState("");
	const [note, setNote] = useState("");
	const [stale, setStale] = useState(false);
	useEffect(() => () => work.current?.abort(), []);

	function reset(current: Draft | null) {
		setConnection(current?.connectionId ?? "");
		setOrigin(current?.origin ?? "");
	}
	const existing = settings?.draft ?? null;
	const dirty =
		!!settings &&
		(origin !== (existing?.origin ?? "") ||
			connectionId !== (existing?.connectionId ?? ""));
	useSettingsFormGuard(dirty, pending === "save", () => {
		reset(existing);
		setError("");
	});

	async function load() {
		work.current?.abort();
		const op = new AbortController();
		work.current = op;
		setPending("load");
		setError("");
		setNote("");
		try {
			const next = await apiFetch<Settings>(base, { signal: op.signal });
			if (op.signal.aborted) return;
			setSettings(next);
			setStation(next.draft?.stationId ?? "");
			reset(next.draft);
			setStale(false);
		} catch {
			if (!op.signal.aborted) {
				setSettings(undefined);
				setStation("");
				reset(null);
				setError(
					"تعذّر تحميل المسودة. تأكد من صلاحيتك واتصالك ثم أعد المحاولة.",
				);
			}
		} finally {
			if (!op.signal.aborted) setPending(undefined);
		}
	}

	async function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!dirty || !station || stale || pending) return;
		const op = new AbortController();
		work.current = op;
		setPending("save");
		setError("");
		setNote("");
		try {
			const next = await apiFetch<Draft>(
				base + "/" + encodeURIComponent(station),
				{
					method: "PUT",
					json: { connectionId, origin, revision: existing?.revision ?? 0 },
					signal: op.signal,
				},
			);
			if (op.signal.aborted) return;
			setSettings((current) => current && { ...current, draft: next });
			reset(next);
			setNote("حُفظت المسودة. لم يُفعَّل استقبال الدفعات.");
		} catch (failure) {
			if (op.signal.aborted) return;
			const code = failure instanceof ApiError ? failure.code : undefined;
			if (code === "aq_config_conflict" || code === "aq_config_lineage") {
				setStale(true);
				setError("تغيّرت المسودة. حمّل آخر نسخة وراجعها قبل إعادة الحفظ.");
			} else if (failure instanceof ApiError && failure.status === 403) {
				setSettings(undefined);
				setStation("");
				reset(null);
				setError("لا يمكن الوصول إلى إعدادات هذه المحطة بالحساب الحالي.");
			} else {
				setError(
					code === "aq_config_invalid"
						? "اكتب نطاق HTTPS دون مسار أو بيانات دخول، ومعرّفًا من أحرف لاتينية أو أرقام أو شرطة."
						: "لم نتمكن من تأكيد الحفظ. أعد المحاولة أو حمّل آخر نسخة.",
				);
			}
		} finally {
			if (!op.signal.aborted) setPending(undefined);
		}
	}

	return (
		<details
			className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 sm:p-4"
			onToggle={(event) => {
				if (event.currentTarget.open && !settings && !pending && !error)
					void load();
			}}
		>
			<summary
				id={title}
				className="min-h-11 cursor-pointer rounded-lg px-1 py-2 font-bold text-slate-900 focus-visible:ring-2 focus-visible:ring-blue-600"
			>
				ربط AQ Tasks
			</summary>
			<div className="space-y-4" role="group" aria-labelledby={title}>
				<p className="max-w-[65ch] text-sm text-slate-700">
					يمكنك تجهيز المسودة هنا. حفظها لا يشغّل استقبال الدفعات ولا يرسل أي طلب
					إلى AQ Tasks.
				</p>
				<p className="max-w-[65ch] text-sm text-slate-700">
					رابط الاستقبال هو عنوان خادم التدريب في مدار؛ يُضبط في AQ Tasks عند
					تجهيز الخدمة المنفصلة.
				</p>
				{settings?.receipts && station === settings.draft?.stationId && connectionId === settings.draft.connectionId && (
					<section className="space-y-1 rounded-lg border p-3 text-sm">
						<h3 className="font-bold">آخر إيصال تدريب · {new Date(settings.receipts.latest.at).toLocaleString("ar")}</h3>
						<p className="break-all">{settings.receipts.latest.batchId}</p>
						<p>مقبول {settings.receipts.latest.accepted} · مكرر {settings.receipts.latest.duplicates} · مرفوض {settings.receipts.latest.rejected}</p>
						<p>معرّفات الموظفين بانتظار المطابقة · {settings.receipts.unmatched.join("، ") || "لا يوجد"}</p>
						{settings.receipts.latest.coverage ? <>
							<p>مطابقة كشف التدريب وقت الإيصال · {settings.receipts.latest.coverage.matched} من {settings.receipts.latest.coverage.total}
								{' · '}{settings.receipts.latest.coverage.reached ? 'تحقّق حدّ 90٪' : 'أقل من 90٪'}</p>
							<p>المتبقي من الكشف · {settings.receipts.latest.coverage.remaining.join("، ") || "لا يوجد"}</p>
						</> : <p>لم يُرفق كشف متفق عليه بهذه البروفة. لا تُحسب نسبة الربط من الدفعات.</p>}
					</section>
				)}
				{pending === "load" && (
					<p role="status" className="text-sm text-slate-700">
						جارٍ تحميل المسودة…
					</p>
				)}
				{error && (
					<p role="alert" className="text-sm text-rose-800">
						{error}
					</p>
				)}
				{((!settings && error) || stale) && (
					<button
						type="button"
						disabled={!!pending}
						className={secondary}
						onClick={() => void load()}
					>
						{stale ? "تحميل آخر نسخة بدل تعديلاتي" : "إعادة المحاولة"}
					</button>
				)}
				{settings && !settings.stations.length && (
					<p role="status" className="text-sm text-slate-700">
						لا توجد محطات متاحة لهذا الحساب.
					</p>
				)}
				{settings && !!settings.stations.length && (
					<form onSubmit={save} className="max-w-xl space-y-3">
						<p className="text-sm font-semibold text-slate-800">
							{existing ? (
								<>
									مسودة محفوظة · المراجعة <bdi>{existing.revision}</bdi>
								</>
							) : (
								"لا توجد مسودة محفوظة"
							)}
						</p>
						<label className="grid gap-1 text-sm font-semibold text-slate-800">
							المحطة
							<select
								className={field}
								value={station}
								disabled={!!existing || !!pending}
								required
								onChange={(event) => {
									setStation(event.target.value);
									setNote("");
								}}
							>
								<option value="" disabled>
									اختر المحطة
								</option>
								{settings.stations.map((entry) => (
									<option key={entry.id} value={entry.id}>
										{entry.name}
									</option>
								))}
							</select>
						</label>
						<label className="grid gap-1 text-sm font-semibold text-slate-800">
							معرّف الاتصال
							<input
								className={field}
								dir="ltr"
								value={connectionId}
								maxLength={64}
								required
								readOnly={!!existing}
								disabled={!!pending || stale}
								pattern="[A-Za-z0-9_\\-]+"
								autoComplete="off"
								spellCheck={false}
								onChange={(event) => {
									setConnection(event.target.value);
									setNote("");
								}}
							/>
						</label>
						<label className="grid gap-1 text-sm font-semibold text-slate-800">
							نطاق روابط AQ Tasks
							<input
								className={field}
								type="url"
								dir="ltr"
								aria-describedby={originHelp}
								value={origin}
								maxLength={253}
								required
								disabled={!!pending || stale}
								autoComplete="off"
								spellCheck={false}
								onChange={(event) => {
									setOrigin(event.target.value);
									setNote("");
								}}
							/>
						</label>
						<p id={originHelp} className="text-sm text-slate-600">
							أدخل نطاق HTTPS فقط، مثل <bdi dir="ltr">https://aq.example</bdi>.
							يُستخدم للتحقق من روابط المواد، وليس لاستقبال الدفعات.
						</p>
						<FormSaveBar
							docked={false}
							saving={pending === "save"}
							status={dirty ? "تعديلات بانتظار الحفظ" : undefined}
						>
							<button
								type="submit"
								disabled={!station || !dirty || !!pending || stale}
								className="min-h-11 rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
							>
								{pending === "save" ? "جارٍ حفظ المسودة…" : "حفظ المسودة"}
							</button>
							<button
								type="button"
								className={secondary}
								disabled={!dirty || !!pending || stale}
								onClick={() => {
									reset(existing);
									setError("");
									setNote("");
								}}
							>
								إلغاء التعديلات
							</button>
						</FormSaveBar>
					</form>
				)}
				{note && (
					<p role="status" className="text-sm text-slate-700">
						{note}
					</p>
				)}
			</div>
		</details>
	);
}
