import { createHmac, randomBytes } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { sendErrorAfterDrain } from './requestBody';

/**
 * Fixed-window in-memory rate limiter. Suitable for a single-instance deployment
 * (SQLite already implies one writer process); put a shared limiter at the proxy if scaling out.
 */
const OVERFLOW_BUCKETS = 512;

export function createRateLimiter(opts: { windowMs: number; max: number; key: (req: Request) => string; message: string; maxKeys?: number }) {
  const maxKeys = opts.maxKeys ?? 10_000;
  const hits = new Map<string, { count: number; resetAt: number }>();

  const salt = randomBytes(16);
  const overflow = new Map<number, { count: number; resetAt: number }>();
  let overflowUntil = 0;
  let lastSweep = 0;
  const overflowEntry = (key: string, now: number) => {
    if (now >= overflowUntil) {
      overflow.clear();
      overflowUntil = now + opts.windowMs;
    }
    const bucket = createHmac('sha256', salt).update(key).digest().readUInt16BE(0) % OVERFLOW_BUCKETS;
    const current = overflow.get(bucket) ?? { count: 0, resetAt: overflowUntil };
    overflow.set(bucket, current);
    return current;
  };
  const purgeExpired = (now: number) => {
    lastSweep = now;
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  };
  const sweep = setInterval(() => purgeExpired(Date.now()), opts.windowMs);
  sweep.unref();

  const rateLimited = (req: Request, res: Response, retryAfter: number) => {
    res.setHeader('Retry-After', String(retryAfter));
    const body = { success: false, error: opts.message, code: 'RATE_LIMITED' };
    if (req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0) {
      return sendErrorAfterDrain(req, res, 429, body);
    }
    return res.status(429).json(body);
  };

  const middleware = (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = opts.key(req);
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      if (!entry && hits.size >= maxKeys && now - lastSweep >= 1000) purgeExpired(now);
      if (!entry && (hits.size >= maxKeys || now < overflowUntil)) {
        // Keep existing counters intact and retain the overflow policy for the
        // whole window. A shared counter can only reduce each client's allowance.
        entry = overflowEntry(key, now);
      } else {
        entry = { count: 0, resetAt: now + opts.windowMs };
        hits.set(key, entry);
      }
    }
    entry.count++;
    res.setHeader('RateLimit-Limit', String(opts.max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, opts.max - entry.count)));
    if (entry.count > opts.max) {
      return rateLimited(req, res, Math.ceil((entry.resetAt - now) / 1000));
    }
    next();
  };

  return Object.assign(middleware, { reset: () => {
    hits.clear();
    overflow.clear();
    overflowUntil = 0;
  } });
}
