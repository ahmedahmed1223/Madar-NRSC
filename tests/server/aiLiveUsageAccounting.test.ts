import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { aiUsageRequestScope } from '../../src/server/aiUsageRollup';

afterEach(() => vi.unstubAllGlobals());

it('keeps one durable accounting record per dispatched OpenAI request and preserves unknown usage', async () => {
  const server = await createTestServer({
    OPENAI_API_KEY: 'fixture-provider-key',
    OPENROUTER_API_KEY: 'fixture-openrouter-key',
    AI_USAGE_TEXT_TARIFFS: JSON.stringify([{ provider: 'openai', modelId: 'gpt-4.1-mini', currency: 'USD',
      priceRef: 'fixture-r1', pricedAt: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z',
      inputPerMillion: '2', outputPerMillion: '8' }]),
    AI_PERSONAL_USAGE_SUMMARY_ENABLED: 'true',
  });
  try {
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const staff = await loginAgent(server.app, 'producer@akhbar.tv');
    const editorUser = server.db.getRow('users', 'usr-2')!.d;
    const scope = aiUsageRequestScope({ actorId: 'usr-2', stationId: editorUser.stationId ?? null,
      departmentId: editorUser.departmentId ?? null });
    const out = { output: [{ type: 'message', id: 'msg_fixture', role: 'assistant', content: [
      { type: 'output_text', annotations: [], text: '{"suggestions":[{"title":"مقترح","reason":"تجربة"}]}' },
    ] }] };
    const fetch = vi.fn()
      .mockImplementationOnce(async () => {
        // Admission must be durable before the provider can see the first bytes.
        const [row] = server.db.readAiUsageFacts(scope, 2);
        expect(JSON.parse(row.fact!)).toMatchObject({ outcome: 'unknown', usage: {}, cost: { kind: 'unknown' } });
        return Response.json({ status: 'completed', ...out,
          usage: { input_tokens: 15, output_tokens: 5, total_tokens: 20 } });
      })
      .mockResolvedValueOnce(Response.json({ status: 'completed', ...out }))
      .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"suggestions":[]}' } }],
        usage: { prompt_tokens: 2, completion_tokens: 0, total_tokens: 2, cost: 0 } }))
      .mockRejectedValueOnce(new TypeError('synthetic connection closed after sending'));
    vi.stubGlobal('fetch', fetch);
    const requestKey = () => Date.now() + '.' + randomUUID();
    const post = (key: string, provider: 'openai' | 'openrouter' = 'openai') => editor.post('/api/v1/ai/copilot')
      .set('X-NRCS-Client', 'web').set('Idempotency-Key', key)
      .send({ provider, mode: 'IDEAS', title: 'مادة اختبار خاصة بالتغطية' });
    const sent = requestKey();
    await post(sent).expect(200);
    await post(sent).expect(409);
    await post(requestKey()).expect(200);
    await post(requestKey(), 'openrouter').expect(200);
    await post(requestKey()).expect(502);
    expect(fetch).toHaveBeenCalledTimes(4);

    const start = new Date().toISOString().slice(0, 10);
    const end = new Date(Date.parse(start) + 86400000).toISOString().slice(0, 10);
    const reportPath = '/api/v1/ai/usage/me?from=' + start + '&until=' + end;
    const report = await editor.get(reportPath).expect(200);
    expect(report.body.data.totals).toMatchObject({
      requests: 4, attempts: 4,
      outcomes: { success: 3, failure: 0, unknown: 1 },
      tokens: {
        input: { sum: '17', known: 2, unknown: 2 },
        output: { sum: '5', known: 2, unknown: 2 },
        total: { sum: '22', known: 2, unknown: 2 },
      },
      cost: { unknown: 2, byCurrency: [{ currency: 'USD', estimated: { amount: '0.00007', attempts: 1 },
        actual: { amount: '0', attempts: 1 } }] },
    });
    const privateFacts = server.db.readAiUsageFacts(scope, 10);
    expect(privateFacts).toHaveLength(4);
    expect(JSON.stringify(privateFacts)).not.toMatch(/fixture-provider-key|مادة اختبار خاصة|synthetic connection closed|مقترح/);
    expect((await staff.get(reportPath).expect(200)).body.data.totals.attempts).toBe(0);
    const backup = await server.db.createBackup();
    const snapshot = new Database(join(server.db.backupsDir, backup.fileName), { readonly: true });
    try {
      expect(snapshot.prepare('SELECT state, COUNT(*) AS n FROM ai_usage_attempt_facts GROUP BY state ORDER BY state').all())
        .toEqual([{ state: 'reserved', n: 1 }, { state: 'settled', n: 3 }]);
    } finally { snapshot.close(); }
  } finally { server.close(); }
});
