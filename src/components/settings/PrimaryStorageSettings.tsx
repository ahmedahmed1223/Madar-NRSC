import { HardDrive } from 'lucide-react';
import { PRIMARY_STORAGE_NAMES, type PrimaryBackupsTarget, type PrimaryStorageTarget, type ResolvedStorageSettings, type StorageStatus } from '../../shared/storage';

const fields = [
  { id: 'primaryMedia', name: 'التخزين الأساسي للوسائط' },
  { id: 'primaryBackups', name: 'التخزين الأساسي للنسخ الاحتياطية' },
] as const;
type PrimaryField = typeof fields[number]['id'];
export type BackupPrimaryReadiness = Record<Exclude<PrimaryStorageTarget, 'local'>, boolean>;
const targets = Object.keys(PRIMARY_STORAGE_NAMES) as PrimaryStorageTarget[];

function available(field: PrimaryField, target: PrimaryBackupsTarget, status: StorageStatus | null, backups: BackupPrimaryReadiness | null) {
  if (target === 'local') return true;
  if (target === 'none') return field === 'primaryBackups';
  if (field === 'primaryBackups') return !!backups?.[target];
  if (target === 'nas') return status?.share.mode === 'direct';
  return !!status?.[target].connected;
}

export function PrimaryStorageSettings({ settings, status, backups, disabled, onChange, onScheduleChange }: {
  settings: ResolvedStorageSettings;
  status: StorageStatus | null;
  backups: BackupPrimaryReadiness | null;
  disabled: boolean;
  onChange: (field: PrimaryField, target: PrimaryBackupsTarget) => void;
  onScheduleChange: (enabled: boolean) => void;
}) {
  const remote = settings.primaryMedia !== 'local' || (settings.primaryBackups !== 'local' && settings.primaryBackups !== 'none');
  return (
    <fieldset disabled={disabled} className="space-y-3 rounded-xl border border-slate-300 bg-white p-3 sm:p-4">
      <legend className="flex items-center gap-2 px-2 text-sm font-bold text-slate-900"><HardDrive className="size-4 text-blue-700" aria-hidden="true" />وجهات التخزين الأساسية</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map(field => (
          <label key={field.id} className="min-w-0 space-y-1 text-sm font-semibold text-slate-800">
            <span>{field.name}</span>
            <select value={settings[field.id]} onChange={event => onChange(field.id, event.target.value as PrimaryBackupsTarget)}
              className="block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900">
              {(field.id === 'primaryBackups' ? [...targets, 'none' as const] : targets).map(target => <option key={target} value={target} disabled={!available(field.id, target, status, backups) && settings[field.id] !== target}>
                {target === 'none' ? 'بدون نسخ احتياطي' : PRIMARY_STORAGE_NAMES[target]}{available(field.id, target, status, backups) ? '' : ' · يلزم التهيئة'}
              </option>)}
            </select>
          </label>
        ))}
      </div>
      <label className="flex min-h-11 items-center gap-3 text-sm font-semibold text-slate-800">
        <input type="checkbox" checked={settings.primaryBackups !== 'none' && settings.scheduledBackups} disabled={settings.primaryBackups === 'none'} onChange={event => onScheduleChange(event.target.checked)}
          aria-describedby="backup-schedule-description" className="size-5 accent-blue-700" />
        تشغيل النسخ الاحتياطية المجدولة
      </label>
      <p id="backup-schedule-description" className="text-xs leading-relaxed text-slate-600">
        {settings.primaryBackups === 'none' ? 'النسخ التلقائي متوقف لعدم اختيار وجهة. اختر وجهة قبل إنشاء نسخة جديدة، وتبقى النسخ الموجودة محفوظة. اختر وجهة قبل الاستعادة أو إعادة التهيئة لحماية الكتابات الحالية.' : 'عند الإيقاف، يمكنك إنشاء نسخة يدويًا من «قاعدة البيانات» باستخدام الوجهة المحددة أعلاه، وتبقى النسخ الموجودة متاحة.'}
      </p>
      {remote && <p className="text-sm leading-relaxed text-slate-700">تحتفظ الوجهة البعيدة المختارة وحدها بالملفات الدائمة لهذا النوع. يحتاج اكتمال الحفظ إلى اتصال بالوجهة وتُستخدم مساحة مرحلية مؤقتة أثناء النقل.</p>}
      <p className="text-xs leading-relaxed text-slate-600">للوسائط، اربط خدمة من تبويب «اتصال الخدمات» أو صِل NAS بخادم مدار. تحتاج النسخ الاحتياطية السحابية إلى وجهة rclone مهيأة على الخادم.</p>
    </fieldset>
  );
}
