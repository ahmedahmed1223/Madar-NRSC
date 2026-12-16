export function decimalClaims(text: string): string[] {
  const latin = text.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) % 16)).replace(/٫/g, '.').replace(/٬/g, '');
  return [...new Set(latin.match(/\d+(?:\.\d+)?/g))];
}
export function claimContexts(text: string) {
  const normalized = text.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) % 16))
    .replace(/٫/g, '.').replace(/٬/g, '').replace(/٪/g, '%');
  return [...normalized.matchAll(/\d+(?:\.\d+)?/g)].map(match => {
    const start = match.index!;
    const before = normalized.slice(Math.max(0, start - 80), start).split(/[،,؛!؟\n]|\.(?!\d)/).pop()!.trim();
    const after = normalized.slice(start + match[0].length, start + match[0].length + 80).split(/[،,؛!؟\n]|\.(?!\d)/)[0].trim();
    return { value: match[0], context: [before, match[0], after].filter(Boolean).join(' ').replace(/\s+/g, ' ') };
  });
}
export function ClaimReview({ request, response }: { request: string; response: string }) {
  const original = decimalClaims(request);
  const claimed = decimalClaims(response);
  if (!claimed.length) return null;
  const newNumbers = claimed.filter(value => !original.includes(value));
  const sources = claimContexts(request);
  const known = new Set(sources.map(item => item.context));
  const changed = claimContexts(response).filter(item => original.includes(item.value) && !known.has(item.context));
  return <details className="aiw-claim-review">
    <summary>مراجعة الأرقام مع نص الطلب</summary>
    <dl>
      <dt>في الطلب</dt><dd>{original.join('، ') || 'لا توجد أرقام'}</dd>
      <dt>في الرد</dt><dd>{claimed.join('، ')}</dd>
      {newNumbers.length > 0 && <><dt>لم ترد في الطلب</dt><dd>{newNumbers.join('، ')}</dd></>}
    </dl>
    {changed.length > 0 && <section>
      <strong>تغيّر سياق الرقم. تحقّق من الجهة والوحدة</strong>
      {changed.slice(0, 20).map((item, index) => <div key={index}>
        <p>الطلب • {sources.filter(source => source.value === item.value).slice(0, 3).map(source => source.context).join(' / ')}</p>
        <p>الرد • <mark>{item.context}</mark></p>
      </div>)}
      {changed.length > 20 && <p>تظهر أول 20 حالة من {changed.length}. راجع بقية الرد.</p>}
    </section>}
    <p>تطابق الرقم وحده لا يثبت صحة المعلومة. راجع المصدر وتاريخ التصحيح قبل الإدراج.</p>
  </details>;
}
