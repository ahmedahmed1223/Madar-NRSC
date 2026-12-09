import { useLayoutEffect, useRef, useState } from "react";
import { downloadCsv } from "../../services/csvExport";
import { exportDocument } from "../../services/documents/exportDoc";
import { ApiError } from "../../services/http";
import {
	sameTaskExportScope,
	taskExportDocument,
	taskExportRows,
} from "../../services/operationalTaskExport";
import {
	loadOperationalTaskReport,
	type TaskReportData,
	type TaskReportFilter,
} from "../../services/operationalTaskReport";

export type OperationalTaskReportResult = {
	request: TaskReportFilter;
	revision: number;
} & ({ data: TaskReportData } | { error: string });

export function useOperationalTaskExport({
	current,
	latest,
	revision,
	stationName,
	setResult,
}: {
	current: TaskReportFilter | false | undefined;
	latest: OperationalTaskReportResult | undefined;
	revision: number;
	stationName: string | undefined;
	setResult: (result: OperationalTaskReportResult) => void;
}) {
	const data = latest && "data" in latest ? latest.data : undefined;
	const [exportStatus, setExportStatus] = useState<{
		request: TaskReportFilter;
		revision: number;
		checking?: boolean;
		note?: string;
	}>();
	const exportController = useRef<AbortController | null>(null);
	const activePrintScope = useRef<AbortSignal | null>(null);
	const access =
		current &&
		exportStatus?.request === current &&
		exportStatus.revision === revision
			? exportStatus
			: undefined;
	useLayoutEffect(() => {
		const scope = new AbortController();
		activePrintScope.current = scope.signal;
		return () => {
			scope.abort();
			exportController.current?.abort();
			exportController.current = null;
		};
	}, [current, latest]);

	async function exportReport(format: "csv" | "print") {
		const printScope = activePrintScope.current;
		if (
			!current ||
			!data ||
			stationName === undefined ||
			!printScope ||
			exportController.current
		)
			return;
		const controller = new AbortController();
		exportController.current = controller;
		setExportStatus({ request: current, revision, checking: true });

		const authorize = async (signal: AbortSignal) => {
			if (printScope.aborted || signal.aborted) return false;
			try {
				// Recheck current authority without silently substituting a different snapshot.
				const fresh = await loadOperationalTaskReport(current, signal);
				if (printScope.aborted || signal.aborted) return false;
				if (!sameTaskExportScope(data, fresh)) {
					setResult({ request: current, revision, data: fresh });
					setExportStatus({
						request: current,
						revision,
						note: "تغيّر التقرير أثناء التحقق. راجع الأرقام المحدّثة ثم أعد التصدير.",
					});
					return false;
				}
				return true;
			} catch (failure) {
				if (printScope.aborted || signal.aborted) return false;
				if (
					failure instanceof ApiError &&
					[401, 403, 404].includes(failure.status)
				) {
					setResult({
						request: current,
						revision,
						error: "لم يعد التقرير متاحًا بهذا الحساب. لم يُصدّر شيء.",
					});
					setExportStatus(undefined);
				} else {
					setExportStatus({
						request: current,
						revision,
						note: "تعذّر التحقق من التقرير قبل التصدير. أعد المحاولة.",
					});
				}
				return false;
			}
		};

		try {
			if (!(await authorize(controller.signal)) || printScope.aborted) return;
			const doc = taskExportDocument(data, stationName);
			if (format === "csv")
				downloadCsv(doc.fileName, taskExportRows(data, stationName));
			else await exportDocument(doc, "pdf", authorize);
			if (!controller.signal.aborted) setExportStatus(undefined);
		} catch {
			if (!controller.signal.aborted)
				setExportStatus({
					request: current,
					revision,
					note: "تعذّر إخراج التقرير. أعد المحاولة.",
				});
		} finally {
			if (exportController.current === controller)
				exportController.current = null;
		}
	}

	return { access, exportReport };
}
