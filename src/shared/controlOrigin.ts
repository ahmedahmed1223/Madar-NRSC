// Provision only the public authority. Never put a browser session or account in an installer.
export function installOrigin(address: string): string {
  const site = new URL(address);
  if (site.username || site.password || site.pathname !== '/' || site.hash || site.search ||
      site.origin.length > 320 || site.hostname.endsWith('.') || site.port === '0' ||
      !(site.protocol === 'https:' || (site.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(site.hostname)))) {
    throw new Error('استخدم عنوان مدار عبر HTTPS أو افتحه على هذا الجهاز لتجهيز الربط.');
  }
  return JSON.stringify({ version: 1, origin: site.origin });
}
