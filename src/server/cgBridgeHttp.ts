import { request } from 'node:https';
import { isIP } from 'node:net';
import { isPublicNetworkAddress, lookupPublicAddress } from './networkDestinations';

const maxResponseBytes = 12 * 1024 * 1024;

export function cgOrigin(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash || url.pathname !== '/') return;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if ((isIP(host) && !isPublicNetworkAddress(host)) || host === 'localhost' || host.endsWith('.localhost')) return;
    return url.origin;
  } catch {
    return undefined;
  }
}

export function cgRequest(origin: string, token: string, route: string, query: string, body?: Buffer, contentType?: string, expiresAt?: number) {
  const target = new URL(origin);
  target.pathname = '/api/integrations/newsroom/v1' + route;
  target.search = query;
  return new Promise<{ status: number; contentType: string; body: Buffer }>((resolve, reject) => {
    const req = request(target, {
      method: body ? 'POST' : 'GET',
      agent: false,
      lookup: lookupPublicAddress,
      signal: AbortSignal.timeout(12_000),
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/json, image/*',
        ...(body && { 'Content-Type': contentType ?? 'application/json', 'Content-Length': body.length }),
        ...(expiresAt && { 'X-Command-Expires-At': String(expiresAt) }),
      },
    }, res => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxResponseBytes) res.destroy(new Error('CG bridge response exceeds limit'));
        else chunks.push(chunk);
      });
      res.once('error', reject);
      res.once('end', () => resolve({ status: res.statusCode ?? 502,
        contentType: res.headers['content-type'] ?? '', body: Buffer.concat(chunks) }));
    });
    req.once('error', reject);
    req.end(body);
  });
}
