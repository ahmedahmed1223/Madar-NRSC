export function decimalClaims(text: string): string[] {
  const latin = text.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) % 16)).replace(/٫/g, '.').replace(/٬/g, '');
  return [...new Set(latin.match(/\d+(?:\.\d+)?/g))];
}
export function ClaimReview({ request, response }: { request: string; response: string }) {
  const original = decimalClaims(request);
  const claimed = decimalClaims(response);
  if (!claimed.length) return null;
  const newNumbers = claimed.filter(value => !original.includes(value));
  return <details className="aiw-claim-review">
    <summary>مراجعة الأرقام مع نص الطلب</summary>
    <dl>
      <dt>في الطلب</dt><dd>{original.join('، ') || 'لا توجد أرقام'}</dd>
      <dt>في الرد</dt><dd>{claimed.join('، ')}</dd>
      {newNumbers.length > 0 && <><dt>لم ترد في الطلب</dt><dd>{newNumbers.join('، ')}</dd></>}
    </dl>
    <p>تطابق الرقم وحده لا يثبت صحة المعلومة. راجع المصدر وتاريخ التصحيح قبل الإدراج.</p>
  </details>;
}
