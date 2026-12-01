export const CG_INTEGRATION_PATH = '/api/integrations/newsroom/v1';

/** The settings field accepts either the site address or the documented integration base URL. */
export function cgEndpointOrigin(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash) return undefined;
  const path = url.pathname.replace(/\/$/, '');
  if (path && path !== CG_INTEGRATION_PATH) return undefined;
  return url.origin;
}
