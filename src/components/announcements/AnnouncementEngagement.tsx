import { Download, RefreshCw } from "lucide-react";
import { useState } from "react";
import {
	formatAnnouncementDate,
	type AnnouncementReport,
	type AnnouncementRecipientReport,
} from "../../shared/announcements";
import { matchesQuery } from "../../shared/search";
import { downloadCsv } from "../../services/csvExport";
import { announcementsApi } from "../../services/announcements";

type Recipient = AnnouncementRecipientReport;
type Props = {
	report: AnnouncementReport;
	location: (person: Recipient) => [string, string];
	refresh: () => void;
	busy: boolean;
};

const percent = (part: number, total: number) =>
	total ? Math.round((part * 100) / total) : 0;
const date = (value?: string) => (value ? formatAnnouncementDate(value) : "");
function secondsUntilAck(person: Recipient) {
	if (!person.displayedAt || !person.acknowledgedAt) return null;
	const elapsed =
		Date.parse(person.acknowledgedAt) - Date.parse(person.displayedAt);
	return Number.isFinite(elapsed) && elapsed >= 0
		? Math.floor(elapsed / 1000)
		: null;
}

function AckInterval({ person }: { person: Recipient }) {
	const seconds = secondsUntilAck(person);
	if (seconds === null) return null;
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	const duration = hours
		? `${hours} س ${minutes} د`
		: minutes
			? `${minutes} د ${seconds % 60} ث`
			: seconds
				? `${seconds} ث`
				: "أقل من ثانية";
	return <span>من أول ظهور إلى التأكيد · {duration}</span>;
}

const control =
	"inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800";

export function AnnouncementEngagement({
	report,
	location,
	refresh,
	busy,
}: Props) {
	const [filter, setFilter] = useState("all");
	const [query, setQuery] = useState("");
	const { total, interaction, responded, recipients } = report;
	const [chosen, setChosen] = useState<string[] | null>(null);
	const [sending, setSending] = useState(false);
	const [summary, setSummary] = useState("");
	const pending = recipients.filter(person => !person.response);
	async function remind() {
		if (!chosen?.length || sending) return;
		setSending(true);
		try {
			const counts = await announcementsApi.remind(report.id, chosen);
			setSummary(`أُرسل إلى ${counts.sent} · أجاب أثناء المراجعة ${counts.answered} · سبق تذكيره ${counts.alreadySent} · غير متاح ${counts.unavailable}`);
			setChosen(null);
			refresh();
		} catch (error) {
			setSummary(error instanceof Error ? error.message : "تعذّر إرسال التذكير");
		} finally {
			setSending(false);
		}
	}
	const stats = [
		["ظهر", report.displayed],
		["فتح", report.opened],
		["أكد الاطلاع", report.acknowledged],
		...(interaction ? [["شارك", responded] as const] : []),
	] as const;
	const selection = recipients.filter((person) => {
		if (filter === "missing" && person.displayedAt) return false;
		if (filter === "unread" && person.openedAt) return false;
		if (filter === "unconfirmed" && person.acknowledgedAt) return false;
		if (filter === "responded" && !person.response) return false;
		if (filter === "pending" && person.response) return false;
		return matchesQuery(
			query,
			person.userName,
			...location(person),
			person.response?.answer ?? "",
		);
	});
	const exportResults = () =>
		downloadCsv(`تقرير-التعميم-${report.id}.csv`, [
			[
				"المستخدم",
				"المحطة",
				"القسم",
				"ظهر له",
				"فتح التعميم",
				"أكد الاطلاع",
				"من أول ظهور إلى التأكيد (ثانية)",
				...(interaction ? [interaction.question, "وقت آخر رد"] : []),
			],
			...selection.map((person) => [
				person.userName,
				...location(person),
				date(person.displayedAt),
				date(person.openedAt),
				date(person.acknowledgedAt),
				secondsUntilAck(person) ?? "",
				...(interaction
					? [person.response?.answer ?? "", date(person.response?.respondedAt)]
					: []),
			]),
		]);
	return (
		<section
			className="min-w-0 space-y-4 text-sm text-slate-800"
			aria-label="الوصول والتفاعل"
		>
			<div
				className={`grid grid-cols-2 gap-3 ${interaction ? "sm:grid-cols-4" : "sm:grid-cols-3"}`}
			>
				{stats.map(([label, value]) => (
					<div key={label} className="space-y-2">
						<div className="flex flex-wrap items-baseline justify-between gap-1">
							<strong>
								{label} {value} من {total}
							</strong>
							<span className="text-xs tabular-nums text-slate-600">
								{percent(value, total)}%
							</span>
						</div>
						<div
							className="h-1.5 overflow-hidden rounded-full bg-slate-100"
							aria-hidden="true"
						>
							<div
								className="h-full rounded-full bg-blue-600"
								style={{ width: percent(value, total) + "%" }}
							/>
						</div>
					</div>
				))}
			</div>
			{interaction && (
				<div className="space-y-2 rounded-xl bg-slate-50 p-3">
					<h3 className="font-bold wrap-anywhere">{interaction.question}</h3>
					{interaction.options?.map((option) => {
						const count = recipients.filter(
							(person) => person.response?.answer === option,
						).length;
						const share = percent(count, responded);
						return (
							<div
								key={option}
								className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3"
							>
								<div className="relative isolate px-2 py-1 wrap-anywhere">
									<span
										aria-hidden="true"
										className="absolute inset-y-0 start-0 -z-10 rounded bg-blue-500/15"
										style={{ width: share + "%" }}
									/>
									{option}
								</div>
								<strong className="tabular-nums">
									{count} · {share}%
								</strong>
							</div>
						);
					})}
					<p className="text-xs text-slate-600">
						لم يردّ {total - responded} من المستلمين.{" "}
						{interaction.options && "نسب الخيارات من المشاركين فقط."} يُحتسب آخر
						رد لكل شخص.
					</p>
				</div>
			)}
			{interaction && pending.length > 0 && (chosen ? <fieldset disabled={sending} className="space-y-2 rounded-lg border p-3">
				<legend>يُستبعد عند الإرسال من ردّ أو سبق تذكيره</legend>
				<div className="max-h-48 overflow-auto">
					{pending.map(person => <label key={person.userId} className="flex min-h-11 items-center gap-2">
						<input type="checkbox" checked={chosen.includes(person.userId)} onChange={event => setChosen(event.target.checked
							? [...chosen, person.userId] : chosen.filter(id => id !== person.userId))} />
						{person.userName}
					</label>)}
				</div>
				<button type="button" className={control} disabled={!chosen.length} onClick={() => void remind()}>تأكيد التذكير ({chosen.length})</button>
				<button type="button" className={control} onClick={() => setChosen(null)}>إلغاء</button>
			</fieldset> : <button type="button" className={control} onClick={() => {
				setChosen(pending.map(person => person.userId)); setSummary("");
			}}>مراجعة تذكير من لم يردّ ({pending.length})</button>)}
			{summary && <p role="status">{summary}</p>}
			<div className="flex flex-wrap items-center gap-2">
				<input
					className={control + " min-w-0 flex-1 basis-48"}
					type="search"
					aria-label="البحث في المستلمين"
					placeholder="الاسم، القسم، المحطة أو الرد"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
				/>
				<select
					className={control}
					aria-label="حالة المستلم"
					value={filter}
					onChange={(event) => setFilter(event.target.value)}
				>
					<option value="all">جميع المستلمين</option>
					<option value="missing">لم يظهر لهم</option>
					<option value="unread">لم يفتحوا</option>
					<option value="unconfirmed">لم يؤكدوا الاطلاع</option>
					{interaction && <option value="responded">المشاركون</option>}
					{interaction && <option value="pending">لم يردّوا</option>}
				</select>
				<button
					className={control}
					type="button"
					disabled={busy}
					onClick={refresh}
				>
					<RefreshCw aria-hidden size={16} />
					تحديث
				</button>
				<button
					className={control}
					type="button"
					disabled={!selection.length}
					onClick={exportResults}
				>
					<Download aria-hidden size={16} />
					تنزيل CSV
				</button>
			</div>
			<p className="text-xs text-slate-600" role="status">
				يعرض التقرير ويصدّر {selection.length} من {total} مستلمًا
			</p>
			<ul className="divide-y divide-slate-200">
				{selection.map((person) => (
					<li
						key={person.userId}
						className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_2fr]"
					>
						<div className="wrap-anywhere">
							<strong>{person.userName}</strong>
							<p className="mt-1 text-xs text-slate-600">
								{location(person).filter(Boolean).join(" · ")}
							</p>
						</div>
						<div className="min-w-0 space-y-2">
							<p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
								<span>
									{person.displayedAt
										? "ظهر " + date(person.displayedAt)
										: "لم يظهر"}
								</span>
								<span>
									{person.openedAt ? "فتح " + date(person.openedAt) : "لم يفتح"}
								</span>
								<span>
									{person.acknowledgedAt
										? "أكد " + date(person.acknowledgedAt)
										: "لم يؤكد"}
								</span>
								<AckInterval person={person} />
							</p>
							{person.response && (
								<div className="border-s-2 border-blue-500 ps-3">
									<p className="whitespace-pre-wrap wrap-anywhere">
										{person.response.answer}
									</p>
									<small className="text-slate-600">
										آخر رد · {date(person.response.respondedAt)}
									</small>
								</div>
							)}
						</div>
					</li>
				))}
			</ul>
		</section>
	);
}
