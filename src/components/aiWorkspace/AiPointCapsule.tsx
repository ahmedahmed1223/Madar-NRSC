import { aiAttemptPoints, type AiPointBalance } from '../../shared/aiPoints';

const renewal = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

export function AiPointCapsule({ points }: { points?: AiPointBalance | null }) {
  if (points === undefined) return null;
  if (!points) return <span role="status" className="text-xs">تعذّر التحقق من رصيد النقاط.</span>;
  const { daily, monthly } = points;
  return <details dir="rtl" className="min-w-0 text-xs leading-6 tabular-nums">
    <summary className="w-fit max-w-full cursor-pointer rounded-full border px-3 py-1 font-semibold">
      نقاطي · {daily.remaining === null ? `استخدمت ${daily.used} اليوم` : `تبقّى ${daily.remaining} اليوم`}
      {monthly.remaining !== null && <> · {monthly.remaining} للشهر</>}
    </summary>
    <div className="space-y-1 px-2 py-1">
      {(['daily', 'monthly'] as const).map(key => {
        const { used, limit, resetsAt } = points[key];
        const label = key === 'daily' ? 'اليوم' : 'الشهر';
        return <div key={key}>
          <b>{label}</b> · {used} {limit === null ? 'نقطة بلا حدّ إضافي' : `من ${limit} نقطة`}
          {limit !== null && limit > 0 && <progress aria-label={'استهلاك نقاط ' + label}
            className="mx-2 inline-block h-2 w-20 align-middle" max={limit} value={Math.min(used, limit)} />}
          <span className="block">يتجدّد في <time dateTime={resetsAt}>{renewal.format(Date.parse(resetsAt))} UTC</time></span>
        </div>;
      })}
      <p>لكل محاولة مقبولة · رسالة أو أمر {aiAttemptPoints()} · مرفق {aiAttemptPoints('ATTACHMENT')} · صورة أو تفريغ صوتي {aiAttemptPoints('VOICE_TRANSCRIBE')}. تسري حصص الطلبات وحدود الإنفاق أيضًا.</p>
    </div>
  </details>;
}
