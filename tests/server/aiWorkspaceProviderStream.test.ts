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

it.each([
  [402, {}, 'insufficient-credit'],
  [200, { error: { code: 402 } }, 'insufficient-credit'],
  [429, { error: { code: 'insufficient_quota' } }, 'insufficient-credit'],
  [429, { error: { code: 'credit_balance_exhausted' } }, 'insufficient-credit'],
  [400, { error: { message: 'Your credit balance is too low to access this API.' } }, 'insufficient-credit'],
  [429, { error: { type: 'rate_limit_error' } }, 'rate-limited'],
  [429, { error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for requests per minute' } }, 'rate-limited'],
] as const)('distinguishes HTTP %i provider errors without retrying (%o)', async (status, body, classification) => {
  const fetch = vi.fn(async () => Response.json(body, { status }));
  vi.stubGlobal('fetch', fetch);
  const chat = input();
  await expect(streamWorkspaceProvider({ provider: 'openrouter', ...chat }, 'test-only-credential'))
    .rejects.toMatchObject({ classification });
  expect(fetch).toHaveBeenCalledOnce();
  expect(chat.onText).not.toHaveBeenCalled();
});

it('bounds reading provider diagnostics and preserves HTTP classification when they are unusable', async () => {
  const cancel = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ error: {
        code: 'credit_balance_exhausted', message: 'x'.repeat(20_000),
      } })));
    },
    cancel,
  }), { status: 429 })));
  await expect(streamWorkspaceProvider({ provider: 'openai', ...input() }, 'test-only-credential'))
    .rejects.toMatchObject({ classification: 'rate-limited' });
  expect(cancel).toHaveBeenCalledOnce();
});

it.each([
  ['openai', { type: 'response.failed', response: { error: { code: 'insufficient_quota' } } }, 'insufficient-credit'],
  ['openrouter', { error: { code: 402, message: 'private' } }, 'insufficient-credit'],
  ['anthropic', { type: 'error', error: { type: 'rate_limit_error' } }, 'rate-limited'],
] as const)('classifies embedded %s errors without forwarding their text', async (provider, event, classification) => {
  const fetch = fixture([event]);
  const chat = input();
  await expect(streamWorkspaceProvider({ provider, ...chat }, 'test-only-credential'))
    .rejects.toMatchObject({ classification, message: 'AI_UPSTREAM_ERROR' });
  expect(fetch).toHaveBeenCalledOnce();
  expect(chat.onText).not.toHaveBeenCalled();
});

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
    expect(JSON.parse(body)).not.toHaveProperty('tools');
    expect(chat.observe.mock.calls[0][0]).not.toHaveProperty('webSearchCalls');
  }
});

const searchCall = { type: 'web_search_call', id: 'ws_1', status: 'completed', action: { type: 'search' } };
const citation = { type: 'url_citation', title: 'عنوان المصدر', url: 'https://news.example/edition', start_index: 2, end_index: 7 };
const outputText = (text: string, annotations: unknown[] = []) => ({ type: 'output_text', text, annotations });
const answer = (...content: unknown[]) => ({ type: 'message', role: 'assistant', status: 'completed', content });
function searchFixture(output: unknown, delta = 'النص') {
  const fake = fixture([
    { type: 'response.output_text.delta', delta },
    { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 8, output_tokens: 2, total_tokens: 10 }, output } },
  ]);
  const chat = { ...input(), provider: 'openai' as const, webSearch: true, onWebResult: vi.fn() };
  return { chat, fake, run: () => streamWorkspaceProvider(chat, 'test-only-credential') };
}

it('opts into one automatic OpenAI search and maps structured citations onto the whole UTF-16 answer', async () => {
  const prefix = '🗞 مقدمة ';
  const body = '🌐 الخبر';
  const { chat, fake, run } = searchFixture([
    { type: 'reasoning' }, searchCall, answer(outputText(prefix), outputText(body, [citation])),
  ], prefix + body);
  await run();
  expect(JSON.parse(String(fake.mock.calls[0][1].body))).toMatchObject({
    store: false, tools: [{ type: 'web_search', search_context_size: 'low' }], tool_choice: 'auto', max_tool_calls: 1,
  });
  expect(chat.observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ webSearchCalls: 1, usage: { input: 8, output: 2, total: 10 } }));
  expect(chat.onWebResult).toHaveBeenCalledExactlyOnceWith({ searched: true, citations: [{
    title: citation.title, url: citation.url, start: prefix.length + '🌐 '.length, end: (prefix + body).length,
  }] });
});

it('forces the one authorised search for a live news request without adding retries', async () => {
  const { chat, fake } = searchFixture([searchCall, answer(outputText('النص'))]);
  await streamWorkspaceProvider({ ...chat, requireWebSearch: true }, 'test-only-credential');
  expect(fake).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fake.mock.calls[0][1].body))).toMatchObject({
    store: false, tools: [{ type: 'web_search' }], tool_choice: 'required', max_tool_calls: 1,
  });
  expect(chat.onWebResult).toHaveBeenCalledExactlyOnceWith({ searched: true, citations: [] });
});

it('does not infer a search or source from text when auto did not call the tool', async () => {
  const text = 'بحثت في https://news.example';
  const { chat, run } = searchFixture([answer(outputText(text))], text);
  await run();
  expect(chat.onWebResult).toHaveBeenCalledExactlyOnceWith({ searched: false, citations: [] });
  expect(chat.observe.mock.calls[0][0].webSearchCalls).toBe(0);
});

it('does not disclose unsafe links, echoed credentials, arbitrary annotations or invalid text ranges', async () => {
  const text = 'اقرأ الخبر https://news.example';
  const links = ['http://news.example', 'https://user:pass@news.example', 'https://news.example/?token=private',
    'https://news.example/test-only-credential', 'https://news.example/%74est-only-credential', 'https://127.0.0.1/private',
    'javascript:alert(0)', 'https://news.example/' + 'a'.repeat(2048)];
  const unsafe = [...links.map(url => ({ ...citation, url })), { ...citation, title: 'test-only-credential' },
    { ...citation, start_index: -1 }, { ...citation, start_index: 7 }, { ...citation, end_index: 200 },
    { ...citation, type: 'text' }, null];
  const { chat, run } = searchFixture([searchCall, answer(outputText(text, unsafe))], text);
  await run();
  expect(chat.onWebResult).toHaveBeenCalledExactlyOnceWith({ searched: true, citations: [] });
});

it('keeps missing, unfinished and inconsistent search evidence unmeasured instead of billing zero', async () => {
  for (const output of [undefined, [], [null], [{ ...searchCall, status: 'failed' }, answer(outputText('النص'))],
    [answer(outputText('النص', [{ ...citation, start_index: 0, end_index: 4 }]))],
    [searchCall, searchCall, answer(outputText('النص'))], [searchCall, { ...answer(outputText('النص')), status: 'incomplete' }],
    [answer(outputText('مختلف'))]]) {
    const { chat, run } = searchFixture(output);
    await run();
    expect(chat.observe.mock.calls[0][0].webSearchCalls).toBeUndefined();
    expect(chat.onWebResult).toHaveBeenCalledExactlyOnceWith({ searched: false, citations: [] });
  }
});

it('bounds structured citations and rejects metadata over the title limit across messages', async () => {
  const valid = Array.from({ length: 35 }, (_, i) => ({ ...citation, url: citation.url + '/' + i }));
  const { chat, run } = searchFixture([
    searchCall, answer(outputText('مقدمة ')), answer(outputText('أ الخبر', [{ ...citation, title: 'أ'.repeat(301) }, ...valid])),
  ], 'مقدمة أ الخبر');
  await run();
  const { citations } = chat.onWebResult.mock.calls[0][0];
  expect(citations).toHaveLength(32);
  expect(citations[0]).toEqual({ title: citation.title, url: valid[0].url, start: 8, end: 13 });
  expect(citations.at(-1).url).toBe(valid[31].url);
});

it('never requests web search from a different adapter or trusts partial stream events', async () => {
  const fake = fixture([{ type: 'response.web_search_call.completed' }, { type: 'response.output_text.delta', delta: 'خبر' }]);
  const chat = { ...input(), webSearch: true, onWebResult: vi.fn() };
  await expect(streamWorkspaceProvider({ provider: 'openrouter', ...chat }, 'test-only-credential')).rejects.toThrow();
  expect(fake).not.toHaveBeenCalled();
  await expect(streamWorkspaceProvider({ provider: 'openai', ...chat }, 'test-only-credential')).rejects.toThrow();
  expect(chat.observe).not.toHaveBeenCalled();
  expect(chat.onWebResult).not.toHaveBeenCalled();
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
