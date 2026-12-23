import { Agent, request as httpRequest } from 'node:http';
import { Readable } from 'node:stream';

/** Local-only Ollama adapter. Its destination is intentionally not configurable. */
const OLLAMA_CHAT_URL = 'http://127.0.0.1:11434/api/chat';
const OLLAMA_SHOW_URL = 'http://127.0.0.1:11434/api/show';
const MAX_MESSAGES = 50;
const MAX_MESSAGE_CHARS = 12_000;
const MAX_INPUT_CHARS = 29_000;
const MAX_OUTPUT_CHARS = 24_000;
const MAX_RESPONSE_BYTES = 1_048_576;
const MAX_LINE_CHARS = 96_000;
const REQUEST_TIMEOUT_MS = 60_000;

// This agent accepts no proxy environment settings. Global fetch may use a proxy even for HTTP localhost.
const localHttpAgent = new Agent({ keepAlive: true, proxyEnv: {} });

const requestLocalOllama: typeof fetch = async (url, init) => {
  if ((url !== OLLAMA_SHOW_URL && url !== OLLAMA_CHAT_URL) ||
      init?.method !== 'POST' || typeof init.body !== 'string') {
    throw new Error('LOCAL_OLLAMA_DESTINATION_INVALID');
  }
  const body = init.body;
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  headers['accept-encoding'] = 'identity';
  headers['content-length'] = String(Buffer.byteLength(body));

  return new Promise<Response>((resolve, reject) => {
    const outgoing = httpRequest(url, {
      agent: localHttpAgent, method: 'POST', headers, signal: init.signal ?? undefined,
    }, incoming => {
      const status = incoming.statusCode ?? 502;
      if (status < 200 || (status >= 300 && status < 400) || status > 599) {
        incoming.destroy();
        reject(new Error('LOCAL_OLLAMA_RESPONSE_INVALID'));
        return;
      }
      if (status >= 400 || status === 204 || status === 205) {
        incoming.destroy();
        resolve(new Response(null, { status }));
        return;
      }
      // IncomingMessage has no text encoding here. Node's byte stream is a web
      // stream at runtime, but Node and DOM declare different BYOB reader types.
      const stream = Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
      resolve(new Response(stream, { status }));
    });
    outgoing.once('error', reject);
    outgoing.end(body);
  });
};

export type LocalChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };
export type LocalChatEvent =
  | { type: 'delta'; sequence: number; text: string }
  | { type: 'usage'; promptEvalCount: number; evalCount: number; elapsedMs: number }
  | { type: 'done'; finishReason: string };

export interface LocalChatAdapterConfig {
  /** Must come from the administrator-controlled AI settings switch. */
  enabled: boolean;
  /** Deployment assertion: Ollama itself is configured with cloud disabled. */
  cloudDisabled: boolean;
  /** Server-owned aliases of locally installed models; never accept this list from a request. */
  models: readonly string[];
  /** Injectable for tests. Production must leave this unset. */
  fetch?: typeof fetch;
}

export interface LocalChatRequest {
  model: string;
  messages: readonly LocalChatMessage[];
  signal?: AbortSignal;
  /** Recheck the active session, role, and settings immediately before chat POST. */
  beforeChat?: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLocalAlias(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 120 &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value) &&
    !/(?:^|:)-?cloud(?:$|:)|-cloud(?:$|:)/i.test(value) &&
    !/(?:^|:)local(?:$|:)/i.test(value);
}

function validateInput(input: LocalChatRequest) {
  if (!isLocalAlias(input.model)) throw new Error('LOCAL_MODEL_NOT_ALLOWED');
  if (!Array.isArray(input.messages) || input.messages.length < 1 || input.messages.length > MAX_MESSAGES) {
    throw new Error('LOCAL_CHAT_INPUT_INVALID');
  }
  let total = 0;
  for (const message of input.messages) {
    if (!message || !['system', 'user', 'assistant'].includes(message.role) ||
      typeof message.content !== 'string' || message.content.length > MAX_MESSAGE_CHARS) {
      throw new Error('LOCAL_CHAT_INPUT_INVALID');
    }
    total += message.content.length;
    if (total > MAX_INPUT_CHARS) throw new Error('LOCAL_CHAT_INPUT_INVALID');
  }
}

async function readJsonBounded(response: Response, limit = 128_000): Promise<unknown> {
  if (!response.body) throw new Error('LOCAL_MODEL_UNVERIFIED');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw new Error('LOCAL_MODEL_UNVERIFIED');
      text += decoder.decode(value, { stream: true });
      if (text.length > limit) throw new Error('LOCAL_MODEL_UNVERIFIED');
    }
    text += decoder.decode();
  } catch {
    throw new Error('LOCAL_MODEL_UNVERIFIED');
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  try { return JSON.parse(text); } catch { throw new Error('LOCAL_MODEL_UNVERIFIED'); }
}

function localModelName(alias: string) {
  // The source suffix is appended after the full alias/tag, preserving names such as foo:tag.
  return `${alias}:local`;
}

function validCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

/** Create an adapter with a fixed loopback-only destination and no credential path. */
export function createLocalChatAdapter(config: LocalChatAdapterConfig) {
  const models = new Set(config.models.filter(isLocalAlias));
  if (!models.size || models.size !== config.models.length || new Set(config.models).size !== config.models.length) {
    throw new Error('LOCAL_CHAT_CONFIG_INVALID');
  }
  const requestFetch = config.fetch ?? requestLocalOllama;

  async function verifyLocalModel(model: string, signal: AbortSignal) {
    let response: Response;
    try {
      response = await requestFetch(OLLAMA_SHOW_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ model: localModelName(model) }),
        signal,
        redirect: 'error',
        cache: 'no-store',
      });
    } catch {
      throw new Error('LOCAL_OLLAMA_UNAVAILABLE');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error('LOCAL_MODEL_UNVERIFIED');
    }
    const details = await readJsonBounded(response);
    if (!isRecord(details) ||
      (details.remote_host !== undefined && details.remote_host !== '') ||
      (details.remote_model !== undefined && details.remote_model !== '')) {
      throw new Error('LOCAL_MODEL_UNVERIFIED');
    }
  }

  /** Metadata-only, no-message check for an explicit administrator action. */
  async function checkModel(model: string): Promise<void> {
    if (!config.cloudDisabled) throw new Error('LOCAL_CHAT_NOT_CONFIGURED');
    if (!isLocalAlias(model) || !models.has(model)) throw new Error('LOCAL_MODEL_NOT_ALLOWED');
    await verifyLocalModel(model, AbortSignal.timeout(REQUEST_TIMEOUT_MS));
  }

  async function* stream(input: LocalChatRequest): AsyncGenerator<LocalChatEvent> {
    if (!config.enabled || !config.cloudDisabled) throw new Error('LOCAL_CHAT_NOT_CONFIGURED');
    validateInput(input);
    if (!models.has(input.model)) throw new Error('LOCAL_MODEL_NOT_ALLOWED');
    const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = input.signal ? AbortSignal.any([timeoutSignal, input.signal]) : timeoutSignal;
    await verifyLocalModel(input.model, signal);
    if (signal.aborted) throw signal.reason ?? new Error('LOCAL_CHAT_ABORTED');

    const body = JSON.stringify({ model: localModelName(input.model), messages: input.messages, stream: true, options: { num_predict: 1536 } });
    // This gate runs after asynchronous model verification, directly before the sensitive request.
    input.beforeChat?.();
    let response: Response;
    const startedAt = performance.now();
    try {
      response = await requestFetch(OLLAMA_CHAT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
        body,
        signal,
        redirect: 'error',
        cache: 'no-store',
      });
    } catch {
      throw new Error('LOCAL_OLLAMA_UNAVAILABLE');
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error('LOCAL_OLLAMA_UNAVAILABLE');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let buffer = '';
    let totalBytes = 0;
    let outputChars = 0;
    let sequence = 0;
    let promptEvalCount: number | undefined;
    let evalCount: number | undefined;
    let finishReason = 'stop';
    const parseLine = (line: string): { text?: string; done: boolean } => {
      if (!line) throw new Error('LOCAL_CHAT_INVALID');
      let parsed: unknown;
      try { parsed = JSON.parse(line); } catch { throw new Error('LOCAL_CHAT_INVALID'); }
      if (!isRecord(parsed) || typeof parsed.done !== 'boolean') throw new Error('LOCAL_CHAT_INVALID');
      if (parsed.error !== undefined) throw new Error('LOCAL_OLLAMA_UNAVAILABLE');
      let text: string | undefined;
      if (parsed.message !== undefined) {
        if (!isRecord(parsed.message) || parsed.message.role !== 'assistant' || typeof parsed.message.content !== 'string' || parsed.message.tool_calls !== undefined) {
          throw new Error('LOCAL_CHAT_INVALID');
        }
        text = parsed.message.content;
        outputChars += text.length;
        if (outputChars > MAX_OUTPUT_CHARS) throw new Error('LOCAL_CHAT_OUTPUT_LIMIT');
      }
      if (parsed.done) {
        if (!validCount(parsed.prompt_eval_count) || !validCount(parsed.eval_count)) throw new Error('LOCAL_CHAT_USAGE_MISSING');
        promptEvalCount = parsed.prompt_eval_count;
        evalCount = parsed.eval_count;
        if (typeof parsed.done_reason === 'string') finishReason = parsed.done_reason.slice(0, 40);
      }
      return { text, done: parsed.done };
    };

    try {
      for (;;) {
        if (signal.aborted) throw signal.reason ?? new Error('LOCAL_CHAT_ABORTED');
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_RESPONSE_BYTES) throw new Error('LOCAL_CHAT_OUTPUT_LIMIT');
        try { buffer += decoder.decode(value, { stream: true }); } catch { throw new Error('LOCAL_CHAT_INVALID'); }
        if (buffer.length > MAX_LINE_CHARS && !buffer.includes('\n')) throw new Error('LOCAL_CHAT_INVALID');
        let newline = buffer.indexOf('\n');
        while (newline >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, '');
          buffer = buffer.slice(newline + 1);
          if (line.length > MAX_LINE_CHARS) throw new Error('LOCAL_CHAT_INVALID');
          const parsed = parseLine(line);
          if (parsed.text) yield { type: 'delta', sequence: sequence++, text: parsed.text };
          if (parsed.done) {
            yield { type: 'usage', promptEvalCount: promptEvalCount!, evalCount: evalCount!, elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)) };
            yield { type: 'done', finishReason };
            return;
          }
          newline = buffer.indexOf('\n');
        }
      }
      try { buffer += decoder.decode(); } catch { throw new Error('LOCAL_CHAT_INVALID'); }
      if (buffer.trim()) {
        if (buffer.length > MAX_LINE_CHARS) throw new Error('LOCAL_CHAT_INVALID');
        const parsed = parseLine(buffer.replace(/\r$/, ''));
        if (parsed.text) yield { type: 'delta', sequence: sequence++, text: parsed.text };
        if (parsed.done) {
          yield { type: 'usage', promptEvalCount: promptEvalCount!, evalCount: evalCount!, elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)) };
          yield { type: 'done', finishReason };
          return;
        }
      }
      throw new Error('LOCAL_CHAT_INVALID');
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? new Error('LOCAL_CHAT_ABORTED');
      if (error instanceof Error && ['LOCAL_CHAT_INVALID', 'LOCAL_CHAT_OUTPUT_LIMIT', 'LOCAL_CHAT_USAGE_MISSING'].includes(error.message)) throw error;
      throw new Error('LOCAL_OLLAMA_UNAVAILABLE');
    } finally {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  return Object.freeze({ stream, checkModel, destination: OLLAMA_CHAT_URL });
}
