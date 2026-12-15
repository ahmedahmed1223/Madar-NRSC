import { request as requestHttp, type IncomingMessage } from 'node:http';
import { request as requestHttps } from 'node:https';
import { isIP } from 'node:net';
import { CopilotConnectorError, copilotHttpError, copilotResponseError, copilotTransportError } from './copilotConnectorResult';
import { isPublicNetworkAddress, lookupPublicAddress } from './networkDestinations';

const ollamaOrigin = 'http://127.0.0.1:11434';
const maxBytes = 512 * 1024;
const requestDeadlineMs = 30_000;
type EndpointProvider = 'ollama' | 'custom';

export function provisionedAiOrigin(provider: EndpointProvider, raw?: string) {
  if (!raw) return undefined;
  if (provider === 'ollama') {
    if (raw !== ollamaOrigin && raw !== ollamaOrigin + '/') {
      throw new Error('AI_OLLAMA_ORIGIN requires the dedicated local service at ' + ollamaOrigin);
    }
    return ollamaOrigin;
  }

  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.port || (raw !== url.origin && raw !== url.origin + '/')) throw new Error();
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) ? !isPublicNetworkAddress(host) : !host.includes('.') || /\.(?:internal|local|localhost|test|invalid|onion)$/.test(host)) {
      throw new Error();
    }
    return url.origin;
  } catch {
    throw new Error('AI_CUSTOM_ORIGIN requires an exact public HTTPS origin on port 443');
  }
}

async function readReply(response: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of response) {
    const buffer = Buffer.isBuffer(part) ? part : Buffer.from(part);
    bytes += buffer.length;
    if (bytes > maxBytes) throw new CopilotConnectorError('provider-invalid');
    parts.push(buffer);
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, bytes))); }
  catch { throw new CopilotConnectorError('provider-invalid'); }
}

/** Use one server-provisioned destination, keeping the verified DNS answer on the connecting socket. */
export async function postProvisionedAiEndpoint(provider: EndpointProvider, origin: string | undefined, secret: string, payload: object,
  stream?: { signal: AbortSignal; receive: (response: IncomingMessage) => Promise<unknown> }) {
  const checked = provisionedAiOrigin(provider, origin);
  if (!checked || (provider === 'custom' && !secret)) throw new Error('AI_NOT_CONFIGURED');
  const custom = provider === 'custom';
  const url = new URL(custom ? '/v1/chat/completions' : '/api/chat', checked);
  const signal = stream?.signal ?? AbortSignal.timeout(requestDeadlineMs);
  const start = performance.now();
  const request = custom ? requestHttps : requestHttp;
  const body = JSON.stringify(payload);
  let receivedHttp = false;

  try {
    const value = await new Promise<unknown>((resolve, reject) => {
      const outgoing = request(url, {
        method: 'POST', signal, agent: false,
        ...(custom ? { lookup: lookupPublicAddress, rejectUnauthorized: true } : {}),
        headers: {
          'Content-Type': 'application/json', Accept: stream ? 'text/event-stream' : 'application/json', 'Content-Length': Buffer.byteLength(body),
          ...(custom ? { Authorization: 'Bearer ' + secret } : {}),
        },
      }, response => {
        receivedHttp = true;
        if (response.statusCode !== 200 || (stream && response.headers['content-type']?.startsWith('application/json'))) {
          void copilotResponseError(response.statusCode ?? 502, response).then(reject, reject);
          return;
        }
        void (stream ? stream.receive(response) : readReply(response)).then(resolve, reject);
      });
      outgoing.once('error', reject);
      outgoing.end(body);
    });
    if (value && typeof value === 'object' && 'error' in value && value.error) throw copilotHttpError(200, value);
    return { value, latencyMs: Math.round(performance.now() - start) };
  } catch (error) {
    throw copilotTransportError(signal.aborted ? signal.reason : error, signal, !receivedHttp);
  }
}
