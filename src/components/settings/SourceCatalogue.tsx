import React, { useState } from 'react';
import { copyTextToClipboard } from '../../services/clipboard';

type CatalogueEntry = { name: string; url: string; kind: 'web' | 'api'; note: string };

// Reference links, not configured sources. Never fetch these on page load.
export const SOURCE_CATALOGUE = [
  { name: 'أوتشا | تحديثات الأرض الفلسطينية المحتلة', url: 'https://www.ochaopt.org/updates', kind: 'web',
    note: 'صفحة تحديثات المكتب الأممي لتنسيق الشؤون الإنسانية.' },
  { name: 'الإحصاء الفلسطيني | البيانات الصحفية', url: 'https://www.pcbs.gov.ps/en/press-releases/', kind: 'web',
    note: 'فهرس البيانات الإحصائية؛ مراقبة الصفحة لا تستورد محتوى ملفات PDF المرفقة.' },
  { name: 'ReliefWeb | واجهة التقارير', url: 'https://apidoc.reliefweb.int/read/resources/reports/', kind: 'api',
    note: 'اختر «ReliefWeb · تقارير فلسطين» في نوع المتابعة وأدخل اسم التطبيق المعتمد. هذا رابط التوثيق، وليس رابط الخلاصة.' },
] as const satisfies readonly CatalogueEntry[];

export type WebCatalogueEntry = Extract<(typeof SOURCE_CATALOGUE)[number], { kind: 'web' }>;

export const SourceCatalogue = ({ disabled, onPrepare }: { disabled: boolean; onPrepare: (source: WebCatalogueEntry) => void }) => {
  const [status, setStatus] = useState('');
  return <details className="rounded-xl border border-slate-200 p-3 text-sm">
    <summary className="cursor-pointer font-bold text-slate-800">دليل المصادر المقترحة</summary>
    <p className="mt-2 text-xs text-slate-600">اختر مصدرًا لتعبئة نموذج الإضافة أو انسخ رابطه. لا يُحفظ المصدر ولا يبدأ الجلب بمجرد اختياره.</p>
    {disabled && <p className="mt-1 text-xs text-slate-600">أكمل إضافة المصدر الجاري أو ألغها قبل اختيار مصدر آخر.</p>}
    <ul className="divide-y divide-slate-200">
      {SOURCE_CATALOGUE.map(entry => <li key={entry.url} className="space-y-1 py-2">
        <strong>{entry.name}</strong>
        <p className="text-xs text-slate-600">{entry.note}</p>
        <span dir="ltr" className="block select-all break-all text-start text-xs font-mono">{entry.url}</span>
        <div className="flex flex-wrap gap-2">
          {entry.kind === 'web' && <button type="button" disabled={disabled}
            onClick={() => { onPrepare(entry); setStatus('تمت تعبئة النموذج. راجع الاسم والموثوقية قبل إضافة المصدر.'); }}
            aria-label={`تعبئة نموذج إضافة ${entry.name}`}
            className="min-h-11 rounded-lg px-2 text-blue-700 hover:bg-blue-50 disabled:opacity-50">تعبئة نموذج الإضافة</button>}
          <button type="button" className="min-h-11 rounded-lg px-2 text-slate-700 hover:bg-slate-100"
            aria-label={`نسخ رابط ${entry.name}`}
            onClick={async event => setStatus(await copyTextToClipboard(entry.url, event.currentTarget) ? `نُسخ رابط ${entry.name}` : 'تعذر النسخ التلقائي. يمكنك تحديد الرابط ونسخه يدويًا.')}>نسخ الرابط</button>
        </div>
      </li>)}
    </ul>
    <p role="status" className="text-xs text-slate-600">{status}</p>
  </details>;
};
