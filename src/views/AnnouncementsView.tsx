import {
	Archive,
	BellRing,
	Download,
	Eye,
	Megaphone,
	PenLine,
	Search,
} from "lucide-react";
import { matchesQuery } from "../shared/search";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AnnouncementBody } from "../components/announcements/AnnouncementBody";
import { AnnouncementComposer } from "../components/announcements/AnnouncementComposer";
import { Modal } from "../components/common/Modal";
import { announcementsApi } from "../services/announcements";
import { apiService } from "../services/api";
import { downloadCsv } from "../services/csvExport";
import { dataStore } from "../services/dataStore";
import { notify } from "../services/notify";
import { RbacService } from "../services/rbacService";
import {
	type AnnouncementRecord,
	type AnnouncementReport,
	announcementExpired,
	formatAnnouncementDate,
} from "../shared/announcements";
import { departmentOptionLabel, departmentsOf } from "../shared/departments";
import { stationsOf } from "../shared/stations";
import type { User } from "../types";

export function AnnouncementsView({ currentUser }: { currentUser: User }) {
	const canPublish = RbacService.hasPermission(
		currentUser,
		"announcements.publish",
	);
	const settings = apiService.getSettings();
	const stations = stationsOf(settings);
	const departments = departmentsOf(settings);
	const staff = apiService.getUsers();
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
	const [rows, setRows] = useState<AnnouncementRecord[]>([]);
	const [composerOpen, setComposerOpen] = useState(false);
	const [detail, setDetail] = useState<AnnouncementRecord | null>(null);
	const [report, setReport] = useState<AnnouncementReport | null>(null);
	const [reportBusyId, setReportBusyId] = useState<string | null>(null);
	const [archivingId, setArchivingId] = useState<string | null>(null);
	const [ackBusy, setAckBusy] = useState(false);
	const [detailError, setDetailError] = useState("");
	const [error, setError] = useState("");
	const [query, setQuery] = useState("");
	const [showArchived, setShowArchived] = useState(false);
	const [loading, setLoading] = useState(true);
	const refresh = useCallback(
		async () => setRows(await announcementsApi.list()),
		[],
	);
	useEffect(() => {
		let active = true;
		void announcementsApi
			.list()
			.then((value) => {
				if (active) setRows(value);
			})
			.catch((failure) => {
				if (active) setError(failure?.message || "تعذر تحميل سجل التعاميم");
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		const unsubscribe = dataStore.subscribe((event) => {
			if (
				event.type === "data-changed" &&
				event.collections.some(
					(name) => name === "announcements" || name === "announcementAcks",
				)
			)
				void refresh().catch(() => undefined);
		});
		return () => {
			active = false;
			unsubscribe();
		};
	}, [refresh]);
	const visibleRows = useMemo(
		() =>
			rows.filter(
				(row) =>
					(showArchived || !row.archivedAt) &&
					matchesQuery(query, row.title, row.body),
			),
		[rows, showArchived, query],
	);
	const audienceName = (row: AnnouncementRecord) => {
		if (!row.audience || row.audience.kind === "all")
			return "كل المستخدمين النشطين";
		if (row.audience.kind === "stations")
			return row.audience.ids
				.map(
					(id) => qualifiedStations.find((item) => item.id === id)?.name || id,
				)
				.join("، ");
		return row.audience.ids
			.map((id) =>
				departments.find((item) => item.id === id)
					? departmentOptionLabel(
							departments.find((item) => item.id === id)!,
							departments,
							qualifiedStations,
							staff,
						)
					: id,
			)
			.join("، ");
	};
	const openRecord = async (row: AnnouncementRecord) => {
		setDetail(row);
		setDetailError("");
		setError("");
		if (row.isRecipient && !announcementExpired(row)) {
			try {
				await announcementsApi.open(row.id);
			} catch (failure: any) {
				setDetailError(failure?.message || "تعذر تسجيل فتح التعميم");
			}
		}
	};
	const showReport = async (row: AnnouncementRecord) => {
		if (reportBusyId) return;
		setReportBusyId(row.id);
		setError("");
		try {
			setReport(await announcementsApi.report(row.id));
		} catch (failure: any) {
			setError(failure?.message || "تعذر تحميل تقرير التعميم");
		} finally {
			setReportBusyId(null);
		}
	};
	const exportReport = () => {
		if (!report) return;
		downloadCsv(`تقرير-التعميم-${report.id}.csv`, [
			["المستخدم", "المحطة", "القسم", "ظهر له", "فتح التعميم", "أكد الاطلاع"],
			...report.recipients.map((recipient) => [
				recipient.userName,
				qualifiedStations.find((item) => item.id === recipient.stationId)
					?.name || "",
				departments.find((item) => item.id === recipient.departmentId)
					? departmentOptionLabel(
							departments.find((item) => item.id === recipient.departmentId)!,
							departments,
							qualifiedStations,
							staff,
						)
					: "",
				recipient.displayedAt
					? formatAnnouncementDate(recipient.displayedAt)
					: "",
				recipient.openedAt ? formatAnnouncementDate(recipient.openedAt) : "",
				recipient.acknowledgedAt
					? formatAnnouncementDate(recipient.acknowledgedAt)
					: "",
			]),
		]);
	};
	const toggleArchive = async (row: AnnouncementRecord) => {
		if (archivingId) return;
		setArchivingId(row.id);
		try {
			await announcementsApi.archive(row.id);
			await refresh();
			notify({
				type: "success",
				message: row.archivedAt ? "أعيد نشر التعميم." : "أُرشف التعميم.",
			});
		} catch (failure: any) {
			setError(failure?.message || "تعذر تحديث التعميم");
		} finally {
			setArchivingId(null);
		}
	};
	return (
		<section
			aria-label="التعاميم والإعلانات"
			className="mx-auto max-w-5xl space-y-5"
			dir="rtl"
		>
			<header className="workspace-heading flex flex-wrap items-start justify-between gap-3">
				<div className="flex items-start gap-3">
					<div className="rounded-xl border border-slate-200 bg-white p-2.5 text-blue-700 shadow-2xs">
						<Megaphone aria-hidden="true" className="size-5" />
					</div>
					<div>
						<h1 className="text-xl font-bold text-slate-900">التعاميم والإعلانات</h1>
						<p className="mt-1 text-xs text-slate-600">
							الإعلانات الرسمية للجمهور المستهدف، وسجل وصولها واطلاع المستخدمين.
						</p>
					</div>
				</div>
				{canPublish && (
					<button
						type="button"
						className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-2xs transition-colors hover:bg-blue-700"
						onClick={() => setComposerOpen(true)}
					>
						<PenLine size={16} aria-hidden="true" /> تعميم جديد
					</button>
				)}
			</header>
			<AnnouncementComposer
				userId={currentUser.id}
				open={canPublish && composerOpen}
				onClose={() => setComposerOpen(false)}
				onPublished={() => {
					void refresh().catch((failure) =>
						setError(failure.message || "تعذر تحديث السجل"),
					);
				}}
			/>
			{error && (
				<div
					role="alert"
					className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800"
				>
					<span>{error}</span>
					<button
						type="button"
						onClick={() => {
							setError("");
							setLoading(true);
							void refresh()
								.catch((failure: any) =>
									setError(failure?.message || "تعذر تحميل سجل التعاميم"),
								)
								.finally(() => setLoading(false));
						}}
						className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
					>
						إعادة المحاولة
					</button>
				</div>
			)}
			<section aria-label="سجل التعاميم" className="space-y-3">
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs">
					<h2 className="text-base font-bold text-slate-900">سجل التعاميم</h2>
					<div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto">
						<div className="relative min-w-0 flex-[1_1_8rem] sm:flex-none">
							<Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" aria-hidden="true" />
							<input
								type="search"
								aria-label="البحث في التعاميم"
								placeholder="ابحث في السجل"
								value={query}
								onChange={(event) => setQuery(event.target.value)}
								className="min-h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50/60 ps-9 pe-2 text-sm sm:w-56 focus:bg-white"
							/>
						</div>
						<button
							type="button"
							aria-pressed={showArchived}
							onClick={() => setShowArchived((value) => !value)}
							className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-2 text-xs font-semibold transition-colors sm:px-3 ${showArchived ? "border-blue-200 bg-blue-50 text-blue-700" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"}`}
						>
							<Archive size={15} aria-hidden="true" />
							{showArchived ? "إخفاء المؤرشف" : "عرض المؤرشف"}
						</button>
					</div>
				</div>
				{loading && (
					<p role="status" className="py-5 text-center text-sm text-slate-600">
						جارٍ تحميل التعاميم…
					</p>
				)}
				{!loading && !error && visibleRows.length === 0 && (
					<p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600">
						{query ? "لا توجد نتائج تطابق البحث." : "لا توجد تعاميم محفوظة."}
					</p>
				)}
				{visibleRows.map((row) => (
					<article
						key={row.id}
						className="space-y-3 rounded-lg border border-slate-200 bg-white p-4"
					>
						<div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,45%)] lg:items-start">
							<div className="min-w-0 flex-1">
								<h3 className="text-base font-bold leading-relaxed text-slate-900 wrap-anywhere">
									{row.title}
								</h3>
								<p className="mt-1 text-xs text-slate-600">
									{row.authorName} · {formatAnnouncementDate(row.createdAt)}
									{row.expiresAt
										? ` · ينتهي ${formatAnnouncementDate(row.expiresAt)}`
										: ""}
									{row.archivedAt
										? " · مؤرشف"
										: announcementExpired(row)
											? " · منتهي الصلاحية"
											: ""}
								</p>
								<p className="mt-1 text-xs text-slate-600">
									الجمهور: {audienceName(row)}
								</p>
							</div>
							<div className="flex flex-wrap items-center gap-2">
								{row.isRecipient && row.acknowledgedAt && (
									<span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-900">
										أكدت الاطلاع · {formatAnnouncementDate(row.acknowledgedAt)}
									</span>
								)}
								{row.recipientCount !== undefined && (
									<span className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-800">
										ظهر {row.displayedCount || 0} من {row.recipientCount}
									</span>
								)}
								{row.openedCount !== undefined && (
									<span className="rounded-full bg-blue-50 px-3 py-1 text-xs text-blue-900">
										فتح {row.openedCount} من {row.recipientCount}
									</span>
								)}
								{row.acknowledgedCount !== undefined && (
									<span className="rounded-full bg-emerald-50 px-3 py-1 text-xs text-emerald-900">
										أكد {row.acknowledgedCount} من {row.recipientCount}
									</span>
								)}
							</div>
						</div>
						<AnnouncementBody
							announcement={row}
							className="line-clamp-4 text-sm leading-6 text-slate-800"
						/>
						<div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
							<button
								type="button"
								onClick={() => void openRecord(row)}
								className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
							>
								<Eye size={16} aria-hidden="true" /> فتح التعميم
							</button>
							{canPublish && (
								<>
									<button
										type="button"
										disabled={reportBusyId === row.id}
										onClick={() => void showReport(row)}
										className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
									>
										<BellRing size={16} aria-hidden="true" />
										{reportBusyId === row.id ? "جارٍ تحميل التقرير…" : "تقرير الاطلاع"}
									</button>
									<button
										type="button"
										disabled={archivingId === row.id}
										onClick={() => void toggleArchive(row)}
										className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
									>
										{row.archivedAt ? (
											"إعادة النشر"
										) : (
											<>
												<Archive size={15} aria-hidden="true" /> أرشفة
											</>
										)}
									</button>
								</>
							)}
						</div>
					</article>
				))}
			</section>
			<Modal
				isOpen={!!detail}
				onClose={() => {
					setDetail(null);
					setDetailError("");
				}}
				title={detail?.title || "التعميم"}
				subtitle={
					detail
						? `${detail.authorName} · ${formatAnnouncementDate(detail.createdAt)}`
						: undefined
				}
				maxWidth="4xl"
			>
				{detail && (
					<div className="space-y-5">
						{detailError && (
							<p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">
								{detailError}
							</p>
						)}
						<p className="text-xs text-slate-600">
							الجمهور: {audienceName(detail)}
						</p>
						<AnnouncementBody
							announcement={detail}
							className="text-sm leading-7 text-slate-900"
						/>
						{detail.isRecipient && !detail.acknowledgedAt && (
							<button
								type="button"
								disabled={ackBusy}
								onClick={() => {
									if (ackBusy) return;
									setAckBusy(true);
									setDetailError("");
									void announcementsApi
										.acknowledge(detail.id)
										.then(async () => {
											await refresh();
											setDetail(null);
										})
										.catch((failure: any) =>
											setDetailError(failure?.message || "تعذر تسجيل الاطلاع"),
										)
										.finally(() => setAckBusy(false));
								}}
								className="min-h-11 rounded-lg bg-blue-600 px-5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50"
							>
								تم الاطلاع
							</button>
						)}
					</div>
				)}
			</Modal>
			<Modal
				isOpen={!!report}
				onClose={() => setReport(null)}
				title={report ? `تقرير الاطلاع · ${report.title}` : "تقرير الاطلاع"}
				maxWidth="6xl"
			>
				{report && (
					<div className="space-y-4">
						<div className="flex flex-wrap items-center justify-between gap-3">
							<p className="text-sm text-slate-700">
								ظهر {report.displayed} · فتح {report.opened} · أكد الاطلاع{" "}
								{report.acknowledged} من {report.total}
							</p>
							<button
								type="button"
								onClick={exportReport}
								className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700"
							>
								<Download size={16} /> تنزيل CSV
							</button>
						</div>
						<div className="max-h-[60vh] overflow-auto rounded-lg border border-slate-200">
							<table className="w-full min-w-[760px] text-right text-sm">
								<thead className="sticky top-0 bg-slate-100 text-xs text-slate-600">
									<tr>
										<th className="p-3">المستخدم</th>
										<th className="p-3">المحطة</th>
										<th className="p-3">القسم</th>
										<th className="p-3">ظهر له</th>
										<th className="p-3">فتح</th>
										<th className="p-3">أكد الاطلاع</th>
									</tr>
								</thead>
								<tbody>
									{report.recipients.map((person) => (
										<tr
											key={person.userId}
											className="border-t border-slate-100"
										>
											<td className="p-3 font-semibold text-slate-800">
												{person.userName}
											</td>
											<td className="p-3">
												{stations.find((item) => item.id === person.stationId)
													?.name || "—"}
											</td>
											<td className="p-3">
												{departments.find(
													(item) => item.id === person.departmentId,
												)?.name || "—"}
											</td>
											<td className="p-3">
												{person.displayedAt
													? formatAnnouncementDate(person.displayedAt)
													: "لم يظهر"}
											</td>
											<td className="p-3">
												{person.openedAt
													? formatAnnouncementDate(person.openedAt)
													: "لم يفتح"}
											</td>
											<td className="p-3">
												{person.acknowledgedAt
													? formatAnnouncementDate(person.acknowledgedAt)
													: "لم يؤكد"}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</div>
				)}
			</Modal>
		</section>
	);
}
