import express, { type ErrorRequestHandler, type NextFunction, type Request, type Response } from 'express';
import { AqPhase1Error, PATH } from './aqTasksPhase1';
import type { receiveAqBatch } from './aqTasksReceipts';

type IngestRequest = Parameters<typeof receiveAqBatch>[0];
type Receipt = ReturnType<typeof receiveAqBatch>;
type Dependencies = {
  enabled: () => boolean;
  ingest: (request: IngestRequest) => Receipt | Promise<Receipt>;
};

const keyHeader = 'x-aq-key-id';
const timestampHeader = 'x-aq-timestamp';
const signatureHeader = 'x-aq-signature';
const singular = new Set([keyHeader, timestampHeader, signatureHeader, 'content-type', 'content-encoding']);

function duplicates(req: Request) {
  const seen = new Set<string>();
  for (let index = 0; index < req.rawHeaders.length; index += 2) {
    const name = req.rawHeaders[index].toLowerCase();
    if (!singular.has(name)) continue;
    if (seen.has(name)) return true;
    seen.add(name);
  }
  return false;
}

function receiptStatus(error: unknown): [number, string] {
  if (error instanceof AqPhase1Error) {
    const status = error.code === 'unauthorized' ? 401 : error.code === 'body_too_large' ? 413 : 400;
    return [status, error.code];
  }
  if (error instanceof Error && 'code' in error && error.code === 'batch_conflict') return [409, 'batch_conflict'];
  return [503, 'receipt_unavailable'];
}

/** Mount only in the explicitly configured rehearsal application, before body readers.
 * This factory is intentionally not imported by the deployed application. */
export function createAqTasksRouter(deps: Dependencies) {
  const router = express.Router({ caseSensitive: true, strict: true });
  const parserError: ErrorRequestHandler = (error, _req, res, _next) => {
    const status = error?.type === 'entity.too.large' ? 413 : error?.type === 'encoding.unsupported' ? 415 : 400;
    res.status(status).json({ error: status === 413 ? 'body_too_large' : status === 415 ? 'unsupported_encoding' : 'invalid_request' });
  };
  router.all(PATH, (req: Request, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    if (!deps.enabled()) { res.status(404).json({ error: 'not_found' }); return; }
    if (req.method !== 'POST') { res.set('Allow', 'POST').status(405).json({ error: 'method_not_allowed' }); return; }
    if (req.originalUrl !== PATH || duplicates(req)) { res.status(400).json({ error: 'invalid_request' }); return; }
    if (!req.is('application/json') || (req.get('content-encoding') || 'identity').toLowerCase() !== 'identity') {
      res.status(415).json({ error: 'unsupported_media_type' }); return;
    }
    next();
  }, express.raw({ type: 'application/json', limit: 256 * 1024, inflate: false }), (req: Request, res: Response) => {
    if (!Buffer.isBuffer(req.body)) { res.status(400).json({ error: 'invalid_request' }); return; }
    const incoming: IngestRequest = {
      method: req.method, target: req.originalUrl, body: req.body,
      keyId: req.headers[keyHeader], timestamp: req.headers[timestampHeader], signature: req.headers[signatureHeader],
    };
    void Promise.resolve().then(() => deps.ingest(incoming)).then(receipt => {
      res.status(200).json(receipt);
    }, error => {
      const [status, code] = receiptStatus(error);
      res.status(status).json({ error: code });
    });
  }, parserError);
  return router;
}
