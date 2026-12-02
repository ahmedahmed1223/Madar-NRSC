import { SettingsPanelTarget } from "./SettingsSectionOverview";
import {
	AlertTriangle,
	CheckCircle2,
	Download,
	HardDrive,
	Upload,
} from "lucide-react";
import type { ChangeEvent } from "react";
import { DemoDataCard } from "./DemoDataCard";
import { TrashRetentionSettings } from "./TrashRetentionSettings";

export interface DataLifecycleSettingsPanelProps {
	backupMsg: { text: string; type: "success" | "error" } | null;
	onExport: () => void;
	onImport: (event: ChangeEvent<HTMLInputElement>) => void;
}

export function DataLifecycleSettingsPanel({
	backupMsg,
	onExport,
	onImport,
}: DataLifecycleSettingsPanelProps) {
	return (
		<div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
			<SettingsPanelTarget id="trash"><TrashRetentionSettings /></SettingsPanelTarget>
			{/* Production Backup & Disaster Recovery Card */}
			<div id="settings-panel-import-export" tabIndex={-1} className="min-w-0 bg-white p-4 sm:p-6 rounded-2xl border border-slate-200 shadow-2xs space-y-4">
				<h3 className="text-sm font-bold text-slate-800 border-b border-slate-100 pb-2 flex items-center gap-2">
					<HardDrive className="w-4 h-4 text-blue-600" aria-hidden="true" />
					<span>التصدير والاستعادة</span>
				</h3>

				{backupMsg && (
					<div
						className={`p-3 rounded-xl text-xs font-bold flex items-center gap-2 ${
							backupMsg.type === "success"
								? "bg-emerald-50 text-emerald-800 border border-emerald-200"
								: "bg-red-50 text-red-800 border border-red-200"
						}`}
					>
						{backupMsg.type === "success" ? (
							<CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
						) : (
							<AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
						)}
						<span>{backupMsg.text}</span>
					</div>
				)}

				<div className="space-y-3 text-xs">
					<div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
						<strong className="text-slate-800 block font-bold text-xs">
							تصدير بيانات العمل الحالية (JSON)
						</strong>
						<p className="text-slate-500 text-2xs">
							ما نزل إلى هذا المتصفح من بيانات العمل (الأخبار الجارية،
							التصنيفات، التغطيات…) في ملف واحد. ليس نسخة احتياطية: لا يشمل
							الحسابات وكلمات المرور ولا الملفات المرفوعة ولا الأخبار المؤرشفة
							الأقدم من مدة العمل. النسخة الاحتياطية الكاملة من «قاعدة البيانات»
							← «نسخة احتياطية كاملة الآن».
						</p>
						<button
							type="button"
							onClick={onExport}
							className="flex items-center gap-1.5 min-h-11 px-3.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold transition-colors"
						>
							<Download className="w-3.5 h-3.5" />
							تنزيل بيانات العمل (JSON)
						</button>
					</div>

					<div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
						<strong className="text-slate-800 block font-bold text-xs">
							إضافة سجلات من ملف تصدير
						</strong>
						<p className="text-slate-500 text-2xs">
							يضيف من ملف التصدير السجلات غير الموجودة فقط، ولا يستبدل ما هو
							موجود.
						</p>
						<label className="inline-flex items-center gap-1.5 min-h-11 px-3.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 rounded-lg font-bold transition-colors cursor-pointer focus-within:ring-2 focus-within:ring-blue-500">
							<Upload className="w-3.5 h-3.5" />
							<span>اختيار ملف واستعادة</span>
							<input
								type="file"
								accept=".json,application/json"
								onChange={onImport}
								className="sr-only"
							/>
						</label>
					</div>
				</div>
			</div>
			<SettingsPanelTarget id="demo-data"><DemoDataCard /></SettingsPanelTarget>
		</div>
	);
}
