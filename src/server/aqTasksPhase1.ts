import { createHash, type KeyObject, verify } from 'node:crypto';
import { TextDecoder } from 'node:util';

export const PATH = '/internal/v1/external-work/batches';
const contract = 'aq-madar/v1';
const maxBytes = 256 * 1024;
const maxSkew = 300_000;

type Request = {
  method: string;
  target: string;
  body: Buffer;
  keyId: unknown;
  timestamp: unknown;
  signature: unknown;
};

export class AqPhase1Error extends Error {
  readonly code: 'invalid_request' | 'body_too_large' | 'unauthorized' | 'invalid_batch';

  constructor(code: AqPhase1Error['code']) {
    super(code);
    this.code = code;
    this.name = 'AqPhase1Error';
  }
}

function dateUtc(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().replace('.000Z', 'Z') === value ? ms : null;
}

/** Key and enabled state must be selected by the server for the configured training connection. */
export function authenticateBatch(
  request: Request,
  policy: { keyId: string; publicKey: KeyObject; enabled: boolean },
  now: number = Date.now(),
): string {
  if (request.method !== 'POST' || request.target !== PATH || !Buffer.isBuffer(request.body))
    throw new AqPhase1Error('invalid_request');
  if (request.body.length > maxBytes) throw new AqPhase1Error('body_too_large');
  const timestamp = dateUtc(request.timestamp);
  if (
    policy.enabled !== true || !/^[A-Za-z0-9_-]{1,64}$/.test(policy.keyId) ||
    request.keyId !== policy.keyId || timestamp === null || !Number.isFinite(now) ||
    Math.abs(now - timestamp) > maxSkew || typeof request.signature !== 'string' ||
    !/^[A-Za-z0-9_-]{86}$/.test(request.signature) || policy.publicKey.type !== 'public' ||
    policy.publicKey.asymmetricKeyType !== 'ed25519'
  ) throw new AqPhase1Error('unauthorized');
  const signature = Buffer.from(request.signature, 'base64url');
  if (signature.length !== 64 || signature.toString('base64url') !== request.signature)
    throw new AqPhase1Error('unauthorized');
  const digest = createHash('sha256').update(request.body).digest('hex');
  const signed = [contract, policy.keyId, 'POST', PATH, request.timestamp, digest].join('\n');
  if (!verify(null, Buffer.from(signed, 'utf8'), policy.publicKey, signature))
    throw new AqPhase1Error('unauthorized');
  return digest;
}

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function parseBatch(body: Buffer): { batchId: string; sentAt: string; items: unknown[] } {
  if (body.length > maxBytes) throw new AqPhase1Error('body_too_large');
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body));
  } catch { throw new AqPhase1Error('invalid_batch'); }
  if (!exact(value, ['contract', 'batchId', 'sentAt', 'items']) || value.contract !== contract ||
      typeof value.batchId !== 'string' || !/^aqb_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value.batchId) ||
      typeof value.sentAt !== 'string' || dateUtc(value.sentAt) === null ||
      !Array.isArray(value.items) || value.items.length < 1 || value.items.length > 200)
    throw new AqPhase1Error('invalid_batch');
  return { batchId: value.batchId, sentAt: value.sentAt, items: value.items };
}

const metricsByKind = {
  montage_task: ['plannedSec', 'actualSec', 'delaySec'],
  episode_prepared: ['guestsTaken', 'guestSec', 'plannedGuestSec'],
  desk_item_written: ['readSec', 'videoSec'],
  news_montage_ready: ['videoSec'],
  presenter_on_air: ['airSec'],
  presenter_episode: ['guestsTaken', 'guestSec'],
  crew_on_air: ['airSec', 'role'],
  broadcast_report: ['airSec', 'faults'],
  daily_log: ['count'],
} as const;

type Kind = keyof typeof metricsByKind;
type ParsedItem = {
  itemId: string; kind: Kind; occurredAt: string; employeeAqId: number; departmentAqId: number;
  title: string; link: string; metrics: Record<string, number | 'director' | 'engineer'>;
};

function positiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Only builds an employee-facing link; Madar never requests this URL on the server. */
function allowedLink(value: unknown, origin: string): value is string {
  if (typeof value !== 'string' || value.length > 250 || !value.startsWith(origin + '/?open=')) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password ||
        url.pathname !== '/' || url.hash || url.searchParams.size !== 1) return false;
    const open = url.searchParams.get('open') ?? '';
    if (/^(task|ep|desk):[1-9]\d{0,15}$/.test(open)) return true;
    const match = /^ops:[1-9]\d{0,15}:(\d{4}-\d{2}-\d{2})$/.exec(open);
    return match !== null && dateUtc(match[1] + 'T00:00:00Z') !== null;
  } catch { return false; }
}

/** No source-controlled station/role, employee names, or content beyond the contract. */
export function validateItem(value: unknown, origin: string): ParsedItem | 'invalid_item' | 'invalid_metrics' {
  if (!exact(value, ['itemId','kind','occurredAt','employee','department','title','link','metrics'])) return 'invalid_item';
  const { itemId, kind, occurredAt, employee, department, title, link, metrics } = value;
  if (typeof kind !== 'string' || !Object.hasOwn(metricsByKind, kind)) return 'invalid_item';
  const targetKind = kind as Kind;
  if (typeof itemId !== 'string' || itemId.length > 160 || !/^aqi_[A-Za-z0-9_-]+$/.test(itemId) ||
      !itemId.startsWith('aqi_' + targetKind + '_') || typeof occurredAt !== 'string' || dateUtc(occurredAt) === null ||
      !exact(employee, ['aqUserId']) || !positiveId(employee.aqUserId) ||
      !exact(department, ['aqId']) || !positiveId(department.aqId) ||
      typeof title !== 'string' || !title.trim() || [...title].length > 200 || /[\u0000-\u001f\u007f]/u.test(title) ||
      !allowedLink(link, origin)) return 'invalid_item';
  if (!exact(metrics, metricsByKind[targetKind])) return 'invalid_metrics';
  const safe: ParsedItem['metrics'] = {};
  for (const field of metricsByKind[targetKind]) {
    const metric = metrics[field];
    if (field === 'role') {
      if (metric !== 'director' && metric !== 'engineer') return 'invalid_metrics';
    } else if (typeof metric !== 'number' || !Number.isFinite(metric) || metric < 0 ||
        metric > Number.MAX_SAFE_INTEGER ||
        (['guestsTaken','faults','count'].includes(field) && !Number.isSafeInteger(metric))) return 'invalid_metrics';
    safe[field] = metric;
  }
  return { itemId, kind: targetKind, occurredAt, employeeAqId: employee.aqUserId,
    departmentAqId: department.aqId, title, link, metrics: safe };
}


export function parseItem(value: unknown, origin: string): ParsedItem | null {
  const result = validateItem(value, origin);
  return typeof result === 'string' ? null : result;
}
