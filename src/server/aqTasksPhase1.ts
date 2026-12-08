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

// JSON.parse accepts duplicate properties. Reject them after verifying syntax, including escaped aliases.
function rejectAmbiguousJson(text: string) {
  const stack: (Set<string> | null)[] = [];
  const tokens = text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\]:,]|[^\s{}\[\]:,"]+/g);
  let previous: string | undefined;
  for (const [token] of tokens) {
    if (token === '{' || token === '[') {
      stack.push(token === '{' ? new Set() : null);
      if (stack.length > 32) throw new AqPhase1Error('invalid_batch');
    } else if (token === '}' || token === ']') stack.pop();
    else if (token === ':' && previous?.startsWith('"')) {
      const keys = stack.at(-1);
      if (keys) {
        const key: string = JSON.parse(previous);
        if (keys.has(key)) throw new AqPhase1Error('invalid_batch');
        keys.add(key);
      }
    }
    previous = token;
  }
}

const stableItemId = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 160 && /^aqi_[A-Za-z0-9_-]+$/.test(value);

export function parseBatch(body: Buffer): { batchId: string; sentAt: string; items: unknown[]; itemIds: string[] } {
  if (body.length > maxBytes) throw new AqPhase1Error('body_too_large');
  let value: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
    value = JSON.parse(text);
    rejectAmbiguousJson(text);
  } catch { throw new AqPhase1Error('invalid_batch'); }
  if (!exact(value, ['contract', 'batchId', 'sentAt', 'items']) || value.contract !== contract ||
      typeof value.batchId !== 'string' || !/^aqb_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value.batchId) ||
      typeof value.sentAt !== 'string' || dateUtc(value.sentAt) === null ||
      !Array.isArray(value.items) || value.items.length < 1 || value.items.length > 200)
    throw new AqPhase1Error('invalid_batch');
  const itemIds: string[] = [];
  const identities = new Set<string>();
  for (const item of value.items) {
    const itemId = item && typeof item === 'object' && Object.hasOwn(item, 'itemId') && item.itemId;
    // AQ cannot acknowledge a rejection without its exact, unambiguous original source ID.
    if (!stableItemId(itemId) || identities.has(itemId)) throw new AqPhase1Error('invalid_batch');
    identities.add(itemId);
    itemIds.push(itemId);
  }
  return { batchId: value.batchId, sentAt: value.sentAt, items: value.items, itemIds };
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
function allowedLink(value: unknown, origin: string, kind: Kind): value is string {
  if (typeof value !== 'string' || value.length > 250 || !value.startsWith(origin + '/?open=')) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password ||
        url.pathname !== '/' || url.hash || url.searchParams.size !== 1) return false;
    const open = url.searchParams.get('open') ?? '';
    const prefix = kind === 'montage_task' ? 'ep' : kind === 'desk_item_written' ? 'desk' :
      kind === 'news_montage_ready' ? 'xl' : null;
    if (prefix) {
      const match = /^(ep|desk|xl):([1-9]\d{0,15})$/.exec(open);
      return match !== null && match[1] === prefix && positiveId(Number(match[2]));
    }
    // The prior signed presenter-on-air fixture deliberately establishes legacy ops links.
    // No link semantics are guessed for the other six kinds in this training receiver.
    if (kind !== 'presenter_on_air') return false;
    const match = /^ops:([1-9]\d{0,15}):(\d{4}-\d{2}-\d{2})$/.exec(open);
    return match !== null && positiveId(Number(match[1])) && dateUtc(match[2] + 'T00:00:00Z') !== null;
  } catch { return false; }
}

/** No source-controlled station/role, employee names, or content beyond the contract. */
export function validateItem(value: unknown, origin: string): ParsedItem | 'invalid_item' | 'invalid_metrics' {
  if (!exact(value, ['itemId','kind','occurredAt','employee','department','title','link','metrics'])) return 'invalid_item';
  const { itemId, kind, occurredAt, employee, department, title, link, metrics } = value;
  if (typeof kind !== 'string' || !Object.hasOwn(metricsByKind, kind)) return 'invalid_item';
  const targetKind = kind as Kind;
  if (!stableItemId(itemId) || !itemId.startsWith('aqi_' + targetKind + '_') ||
      itemId.length <= ('aqi_' + targetKind + '_').length || typeof occurredAt !== 'string' || dateUtc(occurredAt) === null ||
      !exact(employee, ['aqUserId']) || !positiveId(employee.aqUserId) ||
      !exact(department, ['aqId']) || !positiveId(department.aqId) ||
      typeof title !== 'string' || !title.trim() || [...title].length > 200 || /[\u0000-\u001f\u007f]/u.test(title) ||
      !allowedLink(link, origin, targetKind)) return 'invalid_item';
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
