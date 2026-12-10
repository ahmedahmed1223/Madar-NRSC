import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { expect, test } from 'vitest';
import { PATH, authenticateBatch } from '../../src/server/aqTasksPhase1';
import { createAqTasksRouter } from '../../src/server/aqTasksRouter';

test('raw training endpoint preserves signed bytes, blocks duplicate headers and does not call ingestion on bad transport', async () => {
  const keys = generateKeyPairSync('ed25519');
  const policy = { keyId: 'aq-test', publicKey: keys.publicKey, enabled: true };
  const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const body = Buffer.from('{ "معلومة": "تجريبية" }\n');
  const signature = sign(null, Buffer.from(['aq-madar/v1', policy.keyId, 'POST', PATH, timestamp,
    createHash('sha256').update(body).digest('hex')].join('\n')), keys.privateKey).toString('base64url');
  const headers = ['Content-Type', 'application/json', 'Content-Length', String(body.length),
    'X-AQ-Key-Id', policy.keyId, 'X-AQ-Timestamp', timestamp, 'X-AQ-Signature', signature];
  let ingestCount = 0;
  const app = express();
  app.use(createAqTasksRouter({
    enabled: () => true,
    ingest: async (incoming: Parameters<typeof authenticateBatch>[0]) => {
      ingestCount++;
      expect(incoming.body).toEqual(body);
      authenticateBatch(incoming, policy);
      return {batchId: 'fixture', accepted: 1, duplicates: 0, rejected: []};
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const send = (h: string[], target = PATH, bytes = body, method = 'POST') => new Promise<number>((resolve, reject) => {
    const req = httpRequest({host: '127.0.0.1', port, path: target, method, headers: ['Host', '127.0.0.1:' + port, ...h]}, res => {
      res.resume(); res.once('end', () => resolve(res.statusCode || 0));
    });
    req.once('error', reject);
    req.end(bytes);
  });
  try {
    expect(await send(headers)).toBe(200);
    expect(await send([...headers, 'X-AQ-Key-Id', policy.keyId])).toBe(400);
    expect(await send(headers, PATH+'?')).toBe(400);
    expect(await send([...headers, 'Content-Encoding', 'gzip'])).toBe(415);
    expect(await send(['Content-Type','application/json','Content-Length','262145',...headers.slice(4)], PATH, Buffer.alloc(262145))).toBe(413);
    expect(await send(headers, PATH, body, 'GET')).toBe(405);
    expect(ingestCount).toBe(1);
  } finally { await new Promise<void>((resolve,reject) => server.close(error => error ? reject(error) : resolve())); }
});
