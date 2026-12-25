import {
	Archive,
	BellRing,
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
import { SkeletonRows } from "../components/common/SkeletonRows";
import { announcementsApi } from "../services/announcements";
import { confirmDialog } from "../services/dialogs";
import { apiService } from "../services/api";
import { AnnouncementEngagement } from "../components/announcements/AnnouncementEngagement";
import { AnnouncementInteraction } from "../components/announcements/AnnouncementInteraction";
import { interactionLabels } from "../shared/announcements";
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

export function AnnouncementsView({
	currentUser,
	focusId,
	onClearFocus,
}: {
	currentUser: User;
	focusId?: string | null;
	onClearFocus?: () => void;
}) {
	const [dirty, setDirty] = useState(false);
	const [unanswered, setUnanswered] = useState(false);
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
					(!unanswered ||
						(row.isRecipient &&
							row.interaction &&
							!row.response &&
							!row.archivedAt &&
							!announcementExpired(row))) &&
					matchesQuery(
						query,
						row.title,
						row.body,
						row.interaction?.question ?? "",
					),
			),
		[rows, showArchived, query, unanswered],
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
		if (row.isRecipient && !row.archivedAt && !announcementExpired(row)) {
			try {
				await announcementsApi.open(row.id);
			} catch (failure: any) {
				setDetailError(failure?.message || "تعذر تسجيل فتح التعميم");
			}
		}
	};
	useEffect(() => {
		if (!focusId || loading || detail) return;
		const item = rows.find((row) => row.id === focusId);
		if (item) void openRecord(item);
		else {
			onClearFocus?.();
			setError("التعميم غير متاح لحسابك");
		}
	}, [focusId, loading, detail, rows]);
	const showReport = async (row: Pick<AnnouncementRecord, "id">) => {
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
			data-midone-communication="announcements"
			className="mx-auto max-w-5xl space-y-5"
			dir="rtl"
		>
			<header className="workspace-heading flex flex-wrap items-start justify-between gap-3">
				<div className="flex items-start gap-3">
					<div className="rounded-xl border border-slate-200 bg-white p-2.5 text-blue-700 shadow-2xs">
						<Megaphone aria-hidden="true" className="size-5" />
					</div>
					<div>
						<h1 className="text-xl font-bold text-slate-900">
							التعاميم والإعلانات
						</h1>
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
				<div className="midone-announcement-toolbar midone-toolbar flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs">
					<h2 className="text-base font-bold text-slate-900">سجل التعاميم</h2>
					<div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto">
						<div className="relative min-w-0 flex-[1_1_8rem] sm:flex-none">
							<Search
								className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-slate-500"
								aria-hidden="true"
							/>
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
							aria-pressed={unanswered}
							className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-3 text-xs font-semibold aria-pressed:border-blue-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-800"
							onClick={() => setUnanswered((value) => !value)}
						>
							بانتظار ردّي
						</button>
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
				{loading && <SkeletonRows label="جارٍ تحميل التعاميم…" rows={3} variant="cards" />}
				{!loading && !error && visibleRows.length === 0 && (
					<p className="midone-announcement-empty rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600">
						{query ? "لا توجد نتائج تطابق البحث." : "لا توجد تعاميم محفوظة."}
					</p>
				)}
				{visibleRows.map((row) => (
					<article
						key={row.id}
						className="midone-announcement-record midone-panel space-y-3 rounded-lg border border-slate-200 bg-white p-4"
					>
						<div className="midone-announcement-summary grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,45%)] lg:items-start">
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
								{row.interaction && (
									<span className="rounded-lg bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-900">
										{interactionLabels[row.interaction.kind]}{" "}
										{row.isRecipient &&
											(row.response
												? "· تم الرد"
												: !row.archivedAt && !announcementExpired(row)
													? "· بانتظار ردك"
													: "")}
										{row.respondedCount !== undefined &&
											` · شارك ${row.respondedCount} من ${row.recipientCount}`}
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
							className="midone-announcement-preview line-clamp-4 text-sm leading-6 text-slate-800"
						/>
						<div className="midone-announcement-actions flex flex-wrap gap-2 border-t border-slate-100 pt-3">
							<button
								type="button"
								onClick={() => void openRecord(row)}
								className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
							>
								<Eye size={16} aria-hidden="true" /> فتح التعميم
							</button>
							{canPublish && row.recipientCount !== undefined && (
								<>
									<button
										type="button"
										disabled={reportBusyId === row.id}
										onClick={() => void showReport(row)}
										className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
									>
										<BellRing size={16} aria-hidden="true" />
										{reportBusyId === row.id
											? "جارٍ تحميل التقرير…"
											: "تقرير الاطلاع"}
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
				onClose={async () => {
					if (
						dirty &&
						!(await confirmDialog({
							title: "إغلاق التعميم؟",
							message: "لم ترسل الرد بعد. سيُفقد النص إذا أغلقت التعميم.",
							confirmLabel: "تجاهل الرد",
							cancelLabel: "العودة للرد",
							focusCancel: true,
						}))
					)
						return;
					onClearFocus?.();
					setDirty(false);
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
					<div className="midone-announcement-detail space-y-5">
						{detailError && (
							<p
								role="alert"
								className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800"
							>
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
						<AnnouncementInteraction
							key={detail.id}
							announcement={detail}
							onDirtyChange={setDirty}
							onSaved={(response) => {
								setDetail((value) =>
									value?.id === detail.id ? { ...value, response } : value,
								);
								setRows((list) =>
									list.map((row) =>
										row.id === detail.id ? { ...row, response } : row,
									),
								);
							}}
						/>
						{detail.isRecipient &&
							!detail.acknowledgedAt &&
							!detail.archivedAt &&
							!announcementExpired(detail) && (
								<button
									type="button"
									disabled={ackBusy || dirty}
									onClick={() => {
										if (ackBusy) return;
										setAckBusy(true);
										setDetailError("");
										void announcementsApi
											.acknowledge(detail.id)
											.then(async () => {
												await refresh();
												onClearFocus?.();
												setDetail(null);
											})
											.catch((failure: any) =>
												setDetailError(
													failure?.message || "تعذر تسجيل الاطلاع",
												),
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
					<>
						{error && <p role="alert">{error}</p>}
						<AnnouncementEngagement
							key={report.id}
							report={report}
							busy={!!reportBusyId}
							refresh={() => void showReport(report)}
							location={(person) => {
								const department = departments.find(
									(item) => item.id === person.departmentId,
								);
								return [
									qualifiedStations.find((item) => item.id === person.stationId)
										?.name || "",
									department
										? departmentOptionLabel(
												department,
												departments,
												qualifiedStations,
												staff,
											)
										: "",
								];
							}}
						/>
					</>
				)}
			</Modal>
		</section>
	);
}
