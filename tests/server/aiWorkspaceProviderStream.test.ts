import { Readable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { streamWorkspaceProvider } from '../../src/server/aiWorkspace/providerStream';

vi.mock('../../src/server/aiProvisionedEndpoint', () => ({
  postProvisionedAiEndpoint: async (_name: string, _origin: string, _credential: string, payload: { stream: boolean },
    options: { receive: (stream: Readable) => Promise<void> }) => {
    expect(payload.stream).toBe(true);
    await options.receive(Readable.from([Buffer.from(sse(compatible))]));
  },
}));

const compatible = [
  { choices: [{ delta: { content: 'مرحبًا' }, finish_reason: null }] },
  { choices: [{ delta: {}, finish_reason: 'stop' }] },
  { choices: [], usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 } },
  '[DONE]',
];
const cases = {
  openai: [{ type: 'response.output_text.delta', delta: 'مرحبًا' },
    { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 8, output_tokens: 2, total_tokens: 10 } } }],
  gemini: [{ candidates: [{ content: { parts: [{ text: 'خاص', thought: true }, { text: 'مرحبًا' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 2, totalTokenCount: 10 } }],
  anthropic: [{ type: 'message_start', message: { usage: { input_tokens: 8 } } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'مرحبًا' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }, { type: 'message_stop' }],
  openrouter: compatible, deepseek: compatible, custom: compatible,
};

function sse(events: unknown[]) {
  return events.map(event => ': keepalive\r\ndata: ' + (typeof event === 'string' ? event : JSON.stringify(event)) + '\r\n\r\n').join('');
}

function fixture(events: unknown[]) {
  const data = new TextEncoder().encode(sse(events));
  const fake = vi.fn(async (_url: string, options: RequestInit) => {
    expect(options.redirect).toBe('error');
    return new Response(new ReadableStream({
      start(controller) {
        for (let index = 0; index < data.length; index += 3) controller.enqueue(data.slice(index, index + 3));
        controller.close();
      },
    }), { headers: { 'content-type': 'text/event-stream; charset=UTF-8' } });
  });
  vi.stubGlobal('fetch', fake);
  return fake;
}
const input = () => ({
  messages: [{ role: 'system' as const, content: 'توجيه' }, { role: 'user' as const, content: 'طلب' }],
  model: 'sample', signal: new AbortController().signal, onText: vi.fn(), observe: vi.fn(),
});
afterEach(() => { vi.unstubAllGlobals(); });

it.each(Object.keys(cases) as (keyof typeof cases)[])('streams %s, decoding split Arabic and preserving usage', async provider => {
  const fake = fixture(cases[provider]);
  const chat = input();
  await streamWorkspaceProvider({ provider, ...chat }, 'test-only-credential');
  expect(chat.onText.mock.calls.flat().join('')).toBe('مرحبًا');
  expect(chat.observe).toHaveBeenCalledWith(expect.objectContaining({ usage: expect.objectContaining({ input: 8, output: 2 }) }));
  if (provider !== 'custom') {
    const body = String(fake.mock.calls[0][1].body);
    expect(body).toContain('توجيه');
    expect(body).toContain('طلب');
    expect(body).not.toContain('test-only-credential');
  }
});

it('keeps OpenRouter routing fixed and accounts for the reported final cost exactly once', async () => {
  const fake = fixture([...compatible.slice(0, 2), {
    choices: [], usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10, cost: 0.00002 },
  }, '[DONE]']);
  const chat = input();
  await streamWorkspaceProvider({ provider: 'openrouter', ...chat }, 'test-only-credential');
  expect(fake).toHaveBeenCalledTimes(1);
  const [url, options] = fake.mock.calls[0];
  expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
  expect(JSON.parse(String(options.body))).toMatchObject({
    model: chat.model, stream: true, stream_options: { include_usage: true },
    provider: { allow_fallbacks: false, require_parameters: true },
  });
  expect(chat.observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    usage: { input: 8, output: 2, total: 10 }, cost: { kind: 'actual', amount: '0.00002', currency: 'USD' },
  }));
});

it('keeps missing OpenRouter usage unknown without inventing a zero cost or sending another request', async () => {
  const fake = fixture([...compatible.slice(0, 2), '[DONE]']);
  const chat = input();
  await streamWorkspaceProvider({ provider: 'openrouter', ...chat }, 'test-only-credential');
  expect(fake).toHaveBeenCalledTimes(1);
  expect(chat.observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ usage: {}, cost: { kind: 'unknown' } }));
});

it('rejects incomplete streams, split credential echoes and aborted requests without retry', async () => {
  const chat = input();
  const start = () => streamWorkspaceProvider({ provider: 'openai', ...chat }, 'fixture-key');
  fixture(cases.openai.slice(0, 1));
  await expect(start()).rejects.toThrow();
  chat.onText.mockClear();
  fixture(['fixture-', 'key'].map(delta => ({ type: 'response.output_text.delta', delta })));
  await expect(start()).rejects.toThrow();
  expect(chat.onText).not.toHaveBeenCalled();
  const fake = fixture(cases.openai);
  chat.signal = AbortSignal.abort();
  await expect(start()).rejects.toThrow();
  expect(fake).not.toHaveBeenCalled();
});
