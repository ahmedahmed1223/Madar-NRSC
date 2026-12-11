import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const request = vi.hoisted(() => vi.fn());
vi.mock('node:http', async importOriginal => ({ ...await importOriginal<typeof import('node:http')>(), request }));

import { createLocalChatAdapter, type LocalChatEvent } from '../../src/server/aiWorkspace/localChat';

const model = 'qwen3:8b';
const privateText = 'رسالة اختبار مصطنعة لا تغادر هذا الجهاز';
const unreachableGlobalFetch = vi.fn(() => { throw new Error('Unexpected global transport'); });

async function collect(events: AsyncIterable<LocalChatEvent>) {
  const values: LocalChatEvent[] = [];
  for await (const event of events) values.push(event);
  return values;
}

function localReply(path: string, statusCode: number, body: string) {
  request.mockImplementationOnce((url, options, listener) => {
    expect(String(url)).toBe('http://127.0.0.1:11434/api/' + path);
    expect(options.agent.options.proxyEnv).toEqual({});
    expect(options.method).toBe('POST');
    const client = new EventEmitter();
    return Object.assign(client, { end(input: string) {
      if (path === 'show') expect(input).not.toContain(privateText);
      else expect(JSON.parse(input).messages[0].content).toBe(privateText);
      queueMicrotask(() => listener(Object.assign(Readable.from([Buffer.from(body)]), { statusCode })));
    } });
  });
}

beforeEach(() => { request.mockReset(); vi.stubGlobal('fetch', unreachableGlobalFetch); });
afterEach(() => vi.unstubAllGlobals());

it('keeps local model verification and streaming on the dedicated loopback socket', async () => {
  localReply('show', 200, JSON.stringify({ details: {} }));
  localReply('chat', 200, JSON.stringify({
    message: { role: 'assistant', content: 'حاضر' }, done: true, prompt_eval_count: 2, eval_count: 1,
  }) + '\n');
  const adapter = createLocalChatAdapter({ enabled: true, cloudDisabled: true, models: [model] });
  const events = await collect(adapter.stream({ model, messages: [{ role: 'user', content: privateText }] }));
  expect(events.map(event => event.type)).toEqual(['delta', 'usage', 'done']);
  expect(request).toHaveBeenCalledTimes(2);
  expect(unreachableGlobalFetch).not.toHaveBeenCalled();
});

it('rejects local model verification redirects before sending any chat message', async () => {
  localReply('show', 307, '');
  const adapter = createLocalChatAdapter({ enabled: true, cloudDisabled: true, models: [model] });
  await expect(collect(adapter.stream({
    model, messages: [{ role: 'user', content: privateText }],
  }))).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
  expect(unreachableGlobalFetch).not.toHaveBeenCalled();
});

it('rejects a chat redirect instead of retransmitting message text to the returned location', async () => {
  localReply('show', 200, JSON.stringify({ details: {} }));
  localReply('chat', 302, '');
  const adapter = createLocalChatAdapter({ enabled: true, cloudDisabled: true, models: [model] });
  await expect(collect(adapter.stream({ model, messages: [{ role: 'user', content: privateText }] })))
    .rejects.toThrow('LOCAL_OLLAMA_UNAVAILABLE');
  expect(request).toHaveBeenCalledTimes(2);
  expect(unreachableGlobalFetch).not.toHaveBeenCalled();
});
