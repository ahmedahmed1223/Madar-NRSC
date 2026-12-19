/** The optional designer is a separate app; do not pass it the Madar session or story. */
export function approvedOgrafStudioUrl(value: unknown, madarOrigin: string): string | undefined {
  if (typeof value !== 'string' || !value || value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value)) return;
  try {
    const url = new URL(value);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.origin === madarOrigin ||
        url.username || url.password || url.search || url.hash) return;
    return url.href;
  } catch {
    return;
  }
}
