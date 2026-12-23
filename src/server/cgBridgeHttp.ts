import { request } from 'node:https';
import { isIP } from 'node:net';
import { CG_INTEGRATION_PATH, cgEndpointOrigin } from '../shared/cgEndpoint';
import { isPublicNetworkAddress, lookupPublicAddress } from './networkDestinations';

const maxResponseBytes = 12 * 1024 * 1024;

// Cinegy uses this label verbatim on Telegram and in its air notices. The
// linked subject is independent and must remain the stable account identifier.
export function cgOperatorLabel(fullName?: string): string | undefined {
  const name = fullName?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  if (!name) return undefined;
  const suffix = ' · مدار';
  const visible = name.slice(0, 100 - suffix.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
  return visible ? visible + suffix : undefined;
}

export function cgOrigin(raw: string): string | undefined {
  const origin = cgEndpointOrigin(raw);
  if (!origin) return undefined;
  const host = new URL(origin).hostname.replace(/^\[|\]$/g, '');
  if ((isIP(host) && !isPublicNetworkAddress(host)) || host === 'localhost' || host.endsWith('.localhost')) return undefined;
  return origin;
}

type CgRequestOptions = { subject?: string; method?: 'POST'; operatorDisplayName?: string };

export function cgRequest(origin: string, token: string, route: string, query: string, body?: Buffer,
  contentType?: string, expiresAt?: number, options?: CgRequestOptions) {
  const target = new URL(origin);
  target.pathname = CG_INTEGRATION_PATH + route;
  target.search = query;
  return new Promise<{ status: number; contentType: string; body: Buffer; bridgeTimeMs?: number }>((resolve, reject) => {
    const req = request(target, {
      method: options?.method ?? (body ? 'POST' : 'GET'),
      agent: false,
      lookup: lookupPublicAddress,
      signal: AbortSignal.timeout(12_000),
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/json, image/*',
        ...(body && { 'Content-Type': contentType ?? 'application/json', 'Content-Length': body.length }),
        ...(options?.subject && { 'X-Newsroom-Subject': options.subject }),
        ...(expiresAt && { 'X-Command-Expires-At': String(expiresAt) }),
        ...(options?.operatorDisplayName && {
          'X-Newsroom-Operator-Name': Buffer.from(options.operatorDisplayName, 'utf8').toString('base64url'),
        }),
      },
    }, res => {
      // Only the authenticated bridge knows the clock used by its expiry guard.
      // HTTP Date can be set by a proxy. Never take the time from the browser.
      const time = res.headers['x-newsroom-time-ms'];
      const bridgeTimeMs = typeof time === 'string' && /^\d{13}$/.test(time) ? Number(time) : undefined;
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxResponseBytes) res.destroy(new Error('CG bridge response exceeds limit'));
        else chunks.push(chunk);
      });
      res.once('error', reject);
      res.once('end', () => resolve({ status: res.statusCode ?? 502, bridgeTimeMs,
        contentType: res.headers['content-type'] ?? '', body: Buffer.concat(chunks) }));
    });
    req.once('error', reject);
    req.end(body);
  });
}
