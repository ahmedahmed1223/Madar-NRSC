import { describe, expect, it, vi } from 'vitest';
import { createLocalChatAdapter, type LocalChatEvent } from '../../src/server/aiWorkspace/localChat';

function ndjson(events: unknown[]) {
  return new Response(events.map(event => JSON.stringify(event)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
}

const input = { model: 'qwen3:8b', messages: [{ role: 'user' as const, content: 'مرحبا' }] };

describe('local Ollama workspace adapter', () => {
  it('verifies a local model then streams bounded NDJSON from the fixed loopback API', async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toMatch(/^http:\/\/127\.0\.0\.1:11434\/api\/(show|chat)$/);
      expect(init?.redirect).toBe('error');
      expect(init?.cache).toBe('no-store');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      if (String(url).endsWith('/api/show')) {
        expect(JSON.parse(String(init?.body))).toEqual({ model: 'qwen3:8b:local' });
        return Response.json({ details: { family: 'qwen3' } });
      }
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe('qwen3:8b:local');
      expect(body.stream).toBe(true);
      expect(body.options).toEqual({ num_predict: 1536 });
      expect(body.tools).toBeUndefined();
      return ndjson([
        { model: 'qwen3:8b', message: { role: 'assistant', content: 'أهلًا' }, done: false },
        { model: 'qwen3:8b', message: { role: 'assistant', content: ' بك' }, done: true, done_reason: 'stop', prompt_eval_count: 7, eval_count: 3 },
      ]);
    });
    const adapter = createLocalChatAdapter({ enabled: true, cloudDisabled: true, models: ['qwen3:8b'], fetch: fetchImpl as typeof fetch });
    let approvedBeforeChat = 0;
    const events: LocalChatEvent[] = [];
    for await (const event of adapter.stream({ ...input, beforeChat: () => { approvedBeforeChat++; } })) events.push(event);
    expect(events).toEqual([
      { type: 'delta', sequence: 0, text: 'أهلًا' },
      { type: 'delta', sequence: 1, text: ' بك' },
      expect.objectContaining({ type: 'usage', promptEvalCount: 7, evalCount: 3, elapsedMs: expect.any(Number) }),
      { type: 'done', finishReason: 'stop' },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(approvedBeforeChat).toBe(1);
  });

  it('fails closed unless enabled, cloud-disabled, and the model is allowlisted', async () => {
    const fetchImpl = vi.fn();
    const cases = [
      [{ enabled: false, cloudDisabled: true, models: ['qwen3:8b'] }, input],
      [{ enabled: true, cloudDisabled: false, models: ['qwen3:8b'] }, input],
      [{ enabled: true, cloudDisabled: true, models: ['qwen3:8b'] }, { ...input, model: 'qwen3:cloud' }],
      [{ enabled: true, cloudDisabled: true, models: ['qwen3:8b'] }, { ...input, model: 'qwen3:14b' }],
    ] as const;
    for (const [config, request] of cases) {
      const adapter = createLocalChatAdapter({ ...config, fetch: fetchImpl as typeof fetch });
      await expect(async () => { for await (const _event of adapter.stream(request)) { /* consume */ } }).rejects.toThrow();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects remote Ollama models and never sends chat without verified local metadata', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ remote_host: 'https://ollama.com', remote_model: 'qwen3:8b' }));
    const adapter = createLocalChatAdapter({ enabled: true, cloudDisabled: true, models: ['qwen3:8b'], fetch: fetchImpl as typeof fetch });
    await expect(async () => { for await (const _event of adapter.stream(input)) { /* consume */ } }).rejects.toThrow('LOCAL_MODEL_UNVERIFIED');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('rechecks authorization after local metadata verification and before chat transport', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      calls++;
      return String(url).endsWith('/api/show') ? Response.json({}) : ndjson([]);
    });
    const adapter = createLocalChatAdapter({ enabled: true, cloudDisabled: true, models: ['qwen3:8b'], fetch: fetchImpl as typeof fetch });
    const beforeChat = vi.fn(() => { throw new Error('AI_ACCESS_CHANGED'); });
    await expect(async () => { for await (const _event of adapter.stream({ ...input, beforeChat })) { /* consume */ } }).rejects.toThrow('AI_ACCESS_CHANGED');
    expect(calls).toBe(1);
  });

  it('rejects malformed or incomplete NDJSON streams without exposing upstream text', async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => String(url).endsWith('/api/show')
      ? Response.json({}) : new Response('{not json}\n', { status: 200 }));
    const adapter = createLocalChatAdapter({ enabled: true, cloudDisabled: true, models: ['qwen3:8b'], fetch: fetchImpl as typeof fetch });
    await expect(async () => { for await (const _event of adapter.stream(input)) { /* consume */ } }).rejects.toThrow('LOCAL_CHAT_INVALID');
  });

  it('accepts a 12,000-character user message alongside bounded instructions and history', async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => String(url).endsWith('/api/show')
      ? Response.json({}) : ndjson([{ model: 'qwen3:8b', message: { role: 'assistant', content: '' }, done: true,
        prompt_eval_count: 1, eval_count: 0 }]));
    const adapter = createLocalChatAdapter({ enabled: true, cloudDisabled: true, models: ['qwen3:8b'], fetch: fetchImpl as typeof fetch });
    const messages = [
      { role: 'system' as const, content: 's'.repeat(9_000) },
      { role: 'assistant' as const, content: 'h'.repeat(8_000) },
      { role: 'user' as const, content: 'u'.repeat(12_000) },
    ];
    const events: LocalChatEvent[] = [];
    for await (const event of adapter.stream({ model: 'qwen3:8b', messages })) events.push(event);
    expect(events.at(-1)).toEqual({ type: 'done', finishReason: 'stop' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('offers a metadata-only allowlisted model check without chat text or generation', async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toBe('http://127.0.0.1:11434/api/show');
      expect(init?.method).toBe('POST');
      expect(init?.redirect).toBe('error');
      expect(init?.cache).toBe('no-store');
      expect(String(init?.body)).toBe(JSON.stringify({ model: 'qwen3:8b:local' }));
      return Response.json({ details: { family: 'qwen3' } });
    });
    const adapter = createLocalChatAdapter({ enabled: false, cloudDisabled: true, models: ['qwen3:8b'], fetch: fetchImpl as typeof fetch });
    await adapter.checkModel('qwen3:8b');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await expect(adapter.checkModel('not-allowed:8b')).rejects.toThrow('LOCAL_MODEL_NOT_ALLOWED');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const cloudEnabledAdapter = createLocalChatAdapter({ enabled: false, cloudDisabled: false, models: ['qwen3:8b'], fetch: fetchImpl as typeof fetch });
    await expect(cloudEnabledAdapter.checkModel('qwen3:8b')).rejects.toThrow('LOCAL_CHAT_NOT_CONFIGURED');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
