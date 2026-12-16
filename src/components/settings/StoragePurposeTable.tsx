import { PRIMARY_STORAGE_NAMES, type ResolvedStorageSettings, type StorageStatus } from '../../shared/storage';

export function storagePurposes(status: StorageStatus, settings: ResolvedStorageSettings) {
  const media = status.primaryMedia || settings.primaryMedia;
  const backups = status.primaryBackups || settings.primaryBackups;
  const rows = (['dropbox', 'gdrive', 'share'] as const).map(key => {
    const info = status[key];
    const operation = status.lastCopies?.[key];
    const connected = key === 'share' ? status.share.mode === 'direct' || status.share.bridgeOnline : status[key].connected && !status[key].lastError;
    const primary = key === media || key === 'share' && media === 'nas' && status.share.mode === 'direct';
    return {
      name: key === 'share' ? status.share.mode === 'bridge' ? 'جسر الشبكة' : 'المجلد المشترك' : PRIMARY_STORAGE_NAMES[key],
      purpose: primary ? 'وسائط أساسية' : info.enabled ? 'نسخة وسائط' : 'نسخ الوسائط معطّل',
      source: primary ? 'رفع الملفات' : 'مكتبة مدار',
      alternative: primary ? 'لا تحويل تلقائي' : info.enabled ? PRIMARY_STORAGE_NAMES[media] : '—',
      activity: operation ? (operation.state === 'DONE' ? 'تم النسخ' : operation.state === 'FAILED' ? 'فشل النسخ' : 'قيد الانتظار') + ' · ' + operation.at : 'لا سجل للنسخ',
      impact: !primary && !info.enabled ? '—' : connected ? 'متصل' : primary ? 'تحقق من رفع الوسائط' : 'النسخة الإضافية متأثرة',
    };
  });
  const delivery = status.lastBackupDelivery;
  rows.push({
    name: backups === 'none' ? 'معطّل' : PRIMARY_STORAGE_NAMES[backups],
    purpose: 'النسخ الاحتياطي', source: 'قاعدة بيانات مدار',
    alternative: 'راجع وجهات النسخ الموثّقة',
    activity: delivery ? (delivery.status === 'ok' ? 'آخر تسليم للنظام' : 'تعذر آخر تسليم للنظام') + ' · ' + delivery.at : 'لا سجل للتسليم',
    impact: backups === 'none' || !settings.scheduledBackups ? 'الجدولة متوقفة' : delivery?.status === 'failed' ? 'تحقق من النسخة الأخيرة' : 'راجع جاهزية النسخ',
  });
  return rows;
}

export function StoragePurposeTable({ status, settings }: { status: StorageStatus; settings: ResolvedStorageSettings }) {
  return <details className="rounded-xl border bg-white p-3">
    <summary className="cursor-pointer py-2 font-bold">وظائف وجهات التخزين المحفوظة وأثر التعطل</summary>
    <div className="overflow-auto">
      <table className="w-full text-start text-sm">
        <thead><tr>{['الوجهة', 'الوظيفة', 'المصدر', 'البديل', 'آخر عملية', 'الحالة'].map(label => <th className="p-2 text-start" key={label}>{label}</th>)}</tr></thead>
        <tbody>{storagePurposes(status, settings).map(row => <tr className="border-t" key={row.name + row.purpose}>
          {Object.entries(row).map(([key, text]) => <td key={key} className="p-2">{text}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </details>;
}
