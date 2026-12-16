import { PRIMARY_STORAGE_NAMES, type ResolvedStorageSettings, type StorageStatus } from '../../shared/storage';

type Readiness = Partial<Record<'nas' | 'gdrive' | 'dropbox', boolean>>;
export function storagePurposes(status: StorageStatus, settings: ResolvedStorageSettings, readiness?: Readiness | null) {
  const media = status.primaryMedia || settings.primaryMedia;
  const backups = status.primaryBackups || settings.primaryBackups;
  const rows = (['dropbox', 'gdrive', 'share'] as const).map(key => {
    const info = status[key];
    const operation = status.lastCopies?.[key];
    const connected = operation?.state !== 'FAILED' && (key === 'share' ? status.share.mode === 'direct' || status.share.bridgeOnline : status[key].connected && !status[key].lastError);
    const primary = key === media || key === 'share' && media === 'nas' && status.share.mode === 'direct';
    return {
      name: key === 'share' ? status.share.mode === 'bridge' ? 'جسر الشبكة' : 'المجلد المشترك' : PRIMARY_STORAGE_NAMES[key],
      purpose: primary ? 'وسائط أساسية' : info.enabled ? 'نسخة وسائط' : 'نسخ الوسائط معطّل',
      source: primary ? 'رفع الملفات' : 'مكتبة مدار',
      alternative: primary ? 'لا تحويل تلقائي' : info.enabled ? PRIMARY_STORAGE_NAMES[media] + (settings.keepLocalCopy ? ' · احتفاظ محلي' : ' · قد تُزال النسخة المحلية') : '—',
      activity: operation ? (operation.state === 'DONE' ? 'تم النسخ' : operation.state === 'FAILED' ? 'فشل النسخ' : 'قيد الانتظار') + ' · ' + operation.at : 'لا سجل للنسخ',
      impact: !primary && !info.enabled ? '—' : connected ? 'متصل' : primary ? 'تحقق من رفع الوسائط' : 'النسخة الإضافية متأثرة',
    };
  });
  if (media === 'local' || (media === 'nas' && status.share.mode !== 'direct')) {
    const copies = rows.filter(row => row.purpose === 'نسخة وسائط').map(row => row.name);
    rows.push({ name: PRIMARY_STORAGE_NAMES[media], purpose: 'وسائط أساسية', source: 'رفع الملفات',
      alternative: copies.join('، ') || 'لا وجهة نسخ مفعلة', activity: 'لا سجل لآخر رفع', impact: 'راجع حالة التخزين الأساسي' });
  }
  const delivery = status.lastBackupDelivery?.target === backups ? status.lastBackupDelivery : undefined;
  const ready = backups === 'local' ? true : backups === 'none' ? false : readiness?.[backups];
  rows.push({
    name: backups === 'none' ? 'معطّل' : PRIMARY_STORAGE_NAMES[backups],
    purpose: 'النسخ الاحتياطي', source: 'قاعدة بيانات مدار',
    alternative: delivery?.external ? 'وجهة خارجية إضافية' : 'لا بديل موثّق لهذه الوجهة',
    activity: delivery ? (delivery.status === 'ok' ? 'آخر تسليم للوجهة' : 'تعذر آخر تسليم للوجهة') + ' · ' + delivery.at : 'لا سجل لهذه الوجهة',
    impact: backups === 'none' || !settings.scheduledBackups ? 'الجدولة متوقفة' : delivery?.status === 'failed' ? 'تحقق من النسخة الأخيرة'
      : ready === true ? 'وجهة النسخ مهيأة' : ready === false ? 'وجهة النسخ غير مهيأة' : 'تعذّر التحقق من التهيئة',
  });
  return rows;
}

export function StoragePurposeTable({ status, settings, readiness }: { status: StorageStatus; settings: ResolvedStorageSettings; readiness?: Readiness | null }) {
  return <details className="rounded-xl border bg-white p-3">
    <summary className="cursor-pointer py-2 font-bold">وظائف وجهات التخزين المحفوظة وأثر التعطل</summary>
    <div className="overflow-auto">
      <table className="w-full text-start text-sm">
        <thead><tr>{['الوجهة', 'الوظيفة', 'المصدر', 'البديل', 'آخر عملية', 'الحالة'].map(label => <th className="p-2 text-start" key={label}>{label}</th>)}</tr></thead>
        <tbody>{storagePurposes(status, settings, readiness).map(row => <tr className="border-t" key={row.name + row.purpose}>
          {Object.entries(row).map(([key, text]) => <td key={key} className="p-2">{text}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </details>;
}
