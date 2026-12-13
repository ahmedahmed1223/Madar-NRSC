import { createOpenAI } from '@ai-sdk/openai';
import { generateText, Output } from 'ai';
import { z } from 'zod';
import type { CopilotMode } from './ai';
import { CopilotConnectorError, copilotHttpError, copilotTransportError } from './copilotConnectorResult';
import { copilotMeasurement, measureCopilotResponse, type CopilotMeasurement } from './copilotMeasurement';

const baseURL = 'https://api.openai.com/v1';
const responsesURL = baseURL + '/responses';
const strings = z.array(z.string());
const suggestions = z.object({ suggestions: z.array(z.object({ title: z.string(), reason: z.string() })) });
export const copilotOutputSchemas = {
  TV_REWRITE: z.object({ title: z.string(), summary: z.string(), anchorIntro: z.string(), voiceOver: strings }),
  HEADLINES: z.object({ headlines: z.array(z.object({ title: z.string(), type: z.string(), strap: z.string() })) }),
  ANCHOR_LEAD: z.object({ lead1: z.string(), lead2: z.string() }),
  PROOFREAD: z.object({ notes: strings, paragraphs: strings }),
  BRIEF: z.object({ brief: z.string(), gaps: strings }),
  IDEAS: suggestions,
  QUESTIONS: suggestions,
  GUESTS: suggestions,
  BROADCAST_FORMAT: z.object({
    formatCode: z.string(),
    title: z.string(),
    anchorIntro: z.string(),
    voiceOver: strings,
    soundbiteCue: z.string(),
    estimatedSeconds: z.number(),
    notes: strings,
  }),
  PROMPTER_POLISH: z.object({
    paragraphs: strings,
    breathWarnings: strings,
    diacriticNotes: strings,
  }),
  LOWER_THIRDS: z.object({
    guestTags: z.array(z.object({ name: z.string(), title: z.string() })),
    topicStraps: z.array(z.object({ headline: z.string(), subline: z.string() })),
    breakingTicker: z.string(),
    locationTag: z.object({ reporter: z.string(), location: z.string() }).nullable(),
  }),
  CLAIM_DIFF: z.object({
    comparisons: z.array(z.object({
      claim: z.string(),
      wireId: z.string(),
      sourceQuote: z.string(),
      relation: z.enum(['supports', 'contradicts', 'unclear']),
      reason: z.string(),
    })),
  }),
  HANDOVER_BRIEF: z.object({
    summary: z.string(),
    priorities: strings,
    risks: strings,
  }),
} satisfies Record<CopilotMode, z.ZodType<Record<string, unknown>>>;
const completed = z.object({ status: z.literal('completed') });

export type OpenAiTransport = (send: (secret: string) => Promise<string>) => Promise<unknown>;

export async function generateOpenAiCopilot(options: {
  mode: CopilotMode;
  model: string;
  instructions: string;
  prompt: string;
  maxOutputTokens: number;
  timeoutMs: number;
  transport: OpenAiTransport;
  observe?: (measurement: CopilotMeasurement) => void;
}) {
  let used = false;
  let replyRead = false;
  let launchFailure: unknown;
  const deadline = AbortSignal.timeout(options.timeoutMs);
  const openai = createOpenAI({
    baseURL,
    apiKey: 'madar-injects-key-at-dispatch',
    fetch: async (url, request) => {
      if (used || String(url) !== responsesURL || request?.method !== 'POST') throw new Error('AI_UPSTREAM_ERROR');
      used = true;
      try {
        // OpenAI SDK prepares the payload asynchronously. Recheck the session and
        // resolve the credential at the network boundary, under the vault lock.
        let latencyMs: number | undefined;
        const body = await options.transport(async secret => {
          if (request.signal?.aborted) throw new Error('AI_UPSTREAM_ERROR');
          let receivedHeaders = false;
          try {
            const observed = await measureCopilotResponse(async () => {
              const response = await fetch(responsesURL, {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
                body: request.body,
                signal: request.signal,
                redirect: 'error',
                cache: 'no-store',
              });
              receivedHeaders = true;
              if (!response.ok) {
                await response.body?.cancel().catch(() => undefined);
                throw copilotHttpError(response.status);
              }
              return response.text();
            });
            const payload = observed.value;
            if (payload.includes(secret) || payload.includes(JSON.stringify(secret).slice(1, -1))) {
              throw new CopilotConnectorError('provider-invalid');
            }
            replyRead = true;
            latencyMs = observed.latencyMs;
            return payload;
          } catch (error) {
            throw copilotTransportError(error, deadline, !receivedHeaders);
          }
        });
        if (typeof body !== 'string') throw new Error('AI_UPSTREAM_ERROR');
        if (options.observe) {
          let decoded: { usage?: unknown } | null;
          try { decoded = JSON.parse(body); }
          catch { throw new CopilotConnectorError('provider-invalid'); }
          options.observe(copilotMeasurement('openai', decoded?.usage, latencyMs));
        }
        return new Response(body, { headers: { 'Content-Type': 'application/json' } });
      } catch (error) {
        launchFailure = error;
        throw error;
      }
    },
  });
  try {
    const result = await generateText({
      model: openai.responses(options.model),
      instructions: options.instructions,
      prompt: options.prompt,
      output: Output.object({ name: options.mode.toLowerCase(), schema: copilotOutputSchemas[options.mode] }),
      maxOutputTokens: options.maxOutputTokens,
      maxRetries: 0,
      abortSignal: deadline,
      telemetry: { isEnabled: false },
      include: { responseBody: true },
      providerOptions: { openai: { store: false, strictJsonSchema: true, parallelToolCalls: false } },
    });
    if (result.finishReason !== 'stop' || !completed.safeParse(result.finalStep.response.body).success) {
      throw new CopilotConnectorError('provider-invalid');
    }
    return JSON.stringify(result.output);
  } catch (error) {
    if (launchFailure !== undefined) throw launchFailure;
    if (error instanceof CopilotConnectorError) throw error;
    if (replyRead) {
      throw new CopilotConnectorError('provider-invalid');
    }
    throw new Error('AI_UPSTREAM_ERROR');
  }
}
