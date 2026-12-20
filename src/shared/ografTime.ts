/** Parse seconds or minute:second time without silently carrying or rounding digits. */
export function parseOgrafTimeMs(value: string): number | null {
  const normalized = value.trim().replace(/[٠-٩۰-۹]/g, digit => {
    const code = digit.charCodeAt(0);
    return String(code - (code >= 0x6f0 ? 0x6f0 : 0x660));
  }).replace('٫', '.');
  const clock = /^(\d+):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(normalized);
  const seconds = clock ? null : /^(\d+)(?:\.(\d{1,3}))?$/.exec(normalized);
  if (!clock && !seconds) return null;
  const whole = clock ? Number(clock[1]) * 60 + Number(clock[2]) : Number(seconds![1]);
  const fraction = clock ? clock[3] : seconds![2];
  const result = whole * 1000 + Number((fraction ?? '').padEnd(3, '0'));
  return Number.isSafeInteger(result) ? result : null;
}
