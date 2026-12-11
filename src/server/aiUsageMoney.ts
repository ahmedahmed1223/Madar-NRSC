const amountFormat = /^(0|[1-9][0-9]{0,17})(?:\.([0-9]{1,12}))?$/;
const scale = 10n ** 12n;

export function parseAiMoney(value: unknown): bigint | null {
  const parts = typeof value === 'string' && amountFormat.exec(value);
  if (!parts) return null;
  return BigInt(parts[1]) * scale + BigInt((parts[2] || '').padEnd(12, '0'));
}

export function formatAiMoney(units: bigint): string {
  const fraction = (units % scale).toString().padStart(12, '0').replace(/0+$/, '');
  return `${units / scale}${fraction ? '.' + fraction : ''}`;
}
