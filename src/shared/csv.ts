const signedNumber = /^[+-]?\d+([.,]\d+)?$/u;
const formulaPrefix = /^[=+\-@]/u;
const leadingControls = /^[\t\r\n]/u;
const leadingPadding = /^[\s\p{Cc}\p{Cf}]+/u;

/** Keep CSV quoting, UTF-8 and spreadsheet formula protection consistent across exports. */
export function csvCell(value: unknown): string {
  const text = String(value ?? '');
  const normalizedStart = text.normalize('NFKC').replace(leadingPadding, '');
  const dangerous = leadingControls.test(text) || (formulaPrefix.test(normalizedStart) && !signedNumber.test(text));
  const safe = dangerous ? "'" + text : text;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export function toCsv(rows: readonly (readonly unknown[])[]): string {
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n');
}
