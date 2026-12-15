import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { workspaceWebResultSchema, type WorkspaceWebResult } from '../../shared/aiWorkspaceGeneration';
import { postProvisionedAiEndpoint } from '../aiProvisionedEndpoint';
import { managedGeminiModelId, type AiProvider } from '../config';
import { CopilotConnectorError, copilotHttpError, copilotResponseError, copilotTransportError } from '../copilotConnectorResult';
import { copilotMeasurement, type CopilotMeasurement } from '../copilotMeasurement';
import { isPublicNetworkAddress } from '../networkDestinations';
import type { LocalChatMessage } from './localChat';

type Remote = Exclude<AiProvider, 'ollama'>;
type Input = {
  provider: Remote; model: string; messages: LocalChatMessage[]; signal: AbortSignal;
  customOrigin?: string; onText: (text: string) => void; observe: (usage: CopilotMeasurement) => void;
  webSearch?: boolean; requireWebSearch?: boolean; onWebResult?: (result: WorkspaceWebResult) => void;
};
const invalid = () => new CopilotConnectorError('provider-invalid');
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

function requestFor({ provider, model, messages, webSearch, requireWebSearch }: Input, secret: string): {
  endpoint: string; headers: Record<string, string>; payload: object;
} {
  if ((webSearch && provider !== 'openai') || (requireWebSearch && !webSearch)) throw invalid();
  const system = messages[0].content;
  const input = messages.slice(1);
  const bearer = { Authorization: 'Bearer ' + secret };
  const common = { model, stream: true };
  switch (provider) {
    case 'openai':
      return { endpoint: 'https://api.openai.com/v1/responses', headers: bearer,
        payload: { ...common, store: false, instructions: system, input, max_output_tokens: 5000,
          ...(webSearch === true && {
            tools: [{ type: 'web_search', search_context_size: 'low' }],
            tool_choice: requireWebSearch ? 'required' : 'auto', max_tool_calls: 1,
          }) } };
    case 'gemini': {
      const id = managedGeminiModelId(model);
      if (!id) throw invalid();
      return { endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/' + id + ':streamGenerateContent?alt=sse',
        headers: { 'x-goog-api-key': secret },
        payload: { systemInstruction: { parts: [{ text: system }] }, generationConfig: { maxOutputTokens: 5000 },
          contents: input.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })) } };
    }
    case 'anthropic':
      return { endpoint: 'https://api.anthropic.com/v1/messages', headers: { 'x-api-key': secret, 'anthropic-version': '2023-06-01' },
        payload: { ...common, system, messages: input, max_tokens: 5000 } };
    case 'openrouter':
      return { endpoint: 'https://openrouter.ai/api/v1/chat/completions', headers: bearer,
        payload: { ...common, messages, max_completion_tokens: 5000, stream_options: { include_usage: true },
          provider: { allow_fallbacks: false, require_parameters: true } } };
    case 'deepseek':
      return { endpoint: 'https://api.deepseek.com/chat/completions', headers: bearer,
        payload: { ...common, messages, max_tokens: 5000, thinking: { type: 'disabled' }, stream_options: { include_usage: true } } };
    case 'custom':
      return { endpoint: '', headers: {}, payload: { ...common, messages, max_tokens: 5000, stream_options: { include_usage: true } } };
  }
}

const citationSchema = workspaceWebResultSchema.shape.citations.element;

function publicCitation(title: string, url: string, forbidden: string[]) {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$|\.$/g, '');
    if (isIP(host) ? !isPublicNetworkAddress(host) : !host.includes('.') || /\.(?:local|internal|localhost|lan|home\.arpa)$/.test(host)) return false;
    const decoded = decodeURIComponent(url);
    return !forbidden.some(key => title.includes(key) || url.includes(key) || decoded.includes(key) || host.includes(key.toLowerCase()));
  } catch { return false; }
}

// Only the final Responses output can prove that the optional tool actually ran.
// Absent or inconsistent evidence must not settle a reserved call at zero cost.
function completedSearch(output: unknown, streamed: string, forbidden: string[]): {
  calls?: number; result: WorkspaceWebResult;
} {
  const unverified = { result: { searched: false, citations: [] } };
  if (!Array.isArray(output)) return unverified;
  const citations: WorkspaceWebResult['citations'] = [];
  let offset = 0;
  let calls = 0;
  let cited = false;
  for (const raw of output) {
    const item = record(raw);
    if (item.type === 'reasoning') continue;
    if (item.type === 'web_search_call') {
      if (item.status !== 'completed' || calls > 0) return unverified;
      calls++;
      continue;
    }
    if (item.type !== 'message' || !Array.isArray(item.content) || (item.role && item.role !== 'assistant')
      || (item.status && item.status !== 'completed')) return unverified;
    for (const value of item.content) {
      const part = record(value);
      if (part.type !== 'output_text' || typeof part.text !== 'string' || !streamed.startsWith(part.text, offset)) return unverified;
      if (Array.isArray(part.annotations) && part.annotations.length) {
        // Provider offsets are local character positions. JS slices use UTF-16 offsets.
        const positions = [offset];
        for (const point of part.text) positions.push(positions[positions.length - 1] + point.length);
        for (const annotation of part.annotations) {
          if (citations.length >= 32) break;
          const { type, title, url, start_index: start, end_index: end } = record(annotation);
          if (type === 'url_citation') cited = true;
          if (type !== 'url_citation' || typeof start !== 'number' || typeof end !== 'number') continue;
          const parsed = citationSchema.safeParse({ title, url, start: positions[start], end: positions[end] });
          if (parsed.success && publicCitation(parsed.data.title, parsed.data.url, forbidden)) citations.push(parsed.data);
        }
      }
      offset += part.text.length;
    }
  }
  if (!offset || offset !== streamed.length || (cited && !calls)) return unverified;
  return { calls, result: { searched: calls > 0, citations: calls ? citations : [] } };
}

// Bound both a single SSE frame and the full response, including ignored metadata.
async function* frames(stream: AsyncIterable<Uint8Array>) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let buffer = '';
  for await (const chunk of stream) {
    bytes += chunk.byteLength;
    if (bytes > 2_097_152) throw invalid();
    buffer += decoder.decode(chunk, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop()!;
    if (buffer.length > 256_000) throw invalid();
    for (const part of parts) {
      if (part.length > 256_000) throw invalid();
      const data = part.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (data) yield data;
    }
  }
  if ((buffer + decoder.decode()).trim()) throw invalid();
}

export async function streamWorkspaceProvider(input: Input, secret: string) {
  const { provider, onText, observe } = input;
  const { endpoint, headers, payload } = requestFor(input, secret);
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(60_000)]);
  const started = performance.now();
  const receive = async (stream: AsyncIterable<Uint8Array>) => {
    let usage: Record<string, unknown> = {};
    let finished = false;
    let terminal = false;
    let pending = '';
    let size = 0;
    let streamed = '';
    let search: ReturnType<typeof completedSearch> | undefined;
    const forbidden = [secret, JSON.stringify(secret).slice(1, -1)].filter(Boolean);
    const append = (text: unknown) => {
      if (text == null || text === '') return;
      if (typeof text !== 'string' || finished || (size += text.length) > 24_000) throw invalid();
      if (input.webSearch === true) streamed += text;
      pending += text;
      if (forbidden.some(key => pending.includes(key))) throw invalid();
      // Do not emit a possible key prefix split across stream chunks.
      let hold = 0;
      for (const key of forbidden) {
        for (let i = Math.min(pending.length, key.length - 1); i > hold; i--) {
          if (pending.endsWith(key.slice(0, i))) { hold = i; break; }
        }
      }
      if (hold < pending.length) onText(pending.slice(0, pending.length - hold));
      pending = pending.slice(pending.length - hold);
    };
    for await (const frame of frames(stream)) {
      if (signal.aborted) throw signal.reason;
      if (frame === '[DONE]') {
        if (provider !== 'deepseek' && provider !== 'openrouter' && provider !== 'custom') throw invalid();
        terminal = true;
        break;
      }
      const event = record(JSON.parse(frame));
      if (event.error || event.type === 'error') throw copilotHttpError(200, event);
      if (provider === 'openai') {
        if (event.type === 'response.output_text.delta') append(event.delta);
        if (event.type === 'response.incomplete' || event.type === 'response.failed') throw copilotHttpError(200, event.response);
        if (event.type === 'response.completed') {
          const response = record(event.response);
          if (response.status !== 'completed') throw invalid();
          usage = record(response.usage);
          if (input.webSearch === true) search = completedSearch(response.output, streamed, forbidden);
          terminal = finished = true;
          break;
        }
      } else if (provider === 'gemini') {
        if (event.usageMetadata) usage = record(event.usageMetadata);
        const candidate = record(Array.isArray(event.candidates) ? event.candidates[0] : undefined);
        const parts = record(candidate.content).parts;
        if (Array.isArray(parts)) for (const part of parts) if (!record(part).thought) append(record(part).text);
        if (candidate.finishReason && candidate.finishReason !== 'STOP') throw invalid();
        if (candidate.finishReason === 'STOP') terminal = finished = true;
      } else if (provider === 'anthropic') {
        if (event.type === 'message_start') usage = record(record(event.message).usage);
        const delta = record(event.delta);
        if (event.type === 'content_block_delta' && delta.type === 'text_delta') append(delta.text);
        if (event.type === 'message_delta') {
          usage = { ...usage, ...record(event.usage) };
          finished = delta.stop_reason === 'end_turn';
        }
        if (event.type === 'message_stop') { terminal = true; break; }
      } else {
        if (event.usage) usage = record(event.usage);
        const choice = record(Array.isArray(event.choices) ? event.choices[0] : undefined);
        append(record(choice.delta).content);
        if (choice.finish_reason && choice.finish_reason !== 'stop') throw invalid();
        if (choice.finish_reason === 'stop') finished = true;
      }
    }
    if (!finished || !terminal || size === 0) throw invalid();
    if (pending) onText(pending);
    const measurement = copilotMeasurement(provider, usage, Math.round(performance.now() - started));
    observe(search?.calls === undefined ? measurement : { ...measurement, webSearchCalls: search.calls });
    if (search) input.onWebResult?.(search.result);
  };
  if (!secret || signal.aborted) throw invalid();
  if (provider === 'custom') {
    await postProvisionedAiEndpoint(provider, input.customOrigin, secret, payload, { signal, receive });
    return;
  }
  let response: Response;
  try {
    response = await fetch(endpoint, { method: 'POST', redirect: 'error', signal,
      headers: { ...headers, 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(payload) });
  } catch (error) { throw copilotTransportError(error, signal, true); }
  if (!response.ok || response.headers.get('content-type')?.startsWith('application/json')) {
    throw await copilotResponseError(response.status, response.body);
  }
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    await response.body?.cancel().catch(() => {});
    throw invalid();
  }
  await receive(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]));
}
