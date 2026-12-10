import { createOpenAI } from '@ai-sdk/openai';
import { generateText, NoObjectGeneratedError, NoOutputGeneratedError, Output } from 'ai';
import { z } from 'zod';
import type { CopilotMode } from './ai';
import { copilotMeasurement, measureCopilotResponse, type CopilotMeasurement } from './copilotMeasurement';

const baseURL = 'https://api.openai.com/v1';
const responsesURL = baseURL + '/responses';
const strings = z.array(z.string());
const suggestions = z.object({ suggestions: z.array(z.object({ title: z.string(), reason: z.string() })) });
const schemas = {
  TV_REWRITE: z.object({ title: z.string(), summary: z.string(), anchorIntro: z.string(), voiceOver: strings }),
  HEADLINES: z.object({ headlines: z.array(z.object({ title: z.string(), type: z.string(), strap: z.string() })) }),
  ANCHOR_LEAD: z.object({ lead1: z.string(), lead2: z.string() }),
  PROOFREAD: z.object({ notes: strings, paragraphs: strings }),
  BRIEF: z.object({ brief: z.string(), gaps: strings }),
  IDEAS: suggestions,
  QUESTIONS: suggestions,
  GUESTS: suggestions,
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
  let launchFailure: unknown;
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
              if (!response.ok) {
                await response.body?.cancel();
                throw new Error('AI_UPSTREAM_ERROR');
              }
              return response.text();
            });
            const payload = observed.value;
            if (payload.includes(secret) || payload.includes(JSON.stringify(secret).slice(1, -1))) {
              throw new Error('AI_BAD_RESPONSE');
            }
            latencyMs = observed.latencyMs;
            return payload;
          } catch (error) {
            if (error instanceof Error && error.message === 'AI_BAD_RESPONSE') throw error;
            throw new Error('AI_UPSTREAM_ERROR');
          }
        });
        if (typeof body !== 'string') throw new Error('AI_UPSTREAM_ERROR');
        if (options.observe) options.observe(copilotMeasurement('openai', JSON.parse(body)?.usage, latencyMs));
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
      output: Output.object({ name: options.mode.toLowerCase(), schema: schemas[options.mode] }),
      maxOutputTokens: options.maxOutputTokens,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(options.timeoutMs),
      telemetry: { isEnabled: false },
      include: { responseBody: true },
      providerOptions: { openai: { store: false, strictJsonSchema: true, parallelToolCalls: false } },
    });
    if (result.finishReason !== 'stop' || !completed.safeParse(result.finalStep.response.body).success) {
      throw new Error('AI_BAD_RESPONSE');
    }
    return JSON.stringify(result.output);
  } catch (error) {
    if (launchFailure !== undefined) throw launchFailure;
    if (NoObjectGeneratedError.isInstance(error) || NoOutputGeneratedError.isInstance(error) ||
      (error instanceof Error && error.message === 'AI_BAD_RESPONSE')) throw new Error('AI_BAD_RESPONSE');
    throw new Error('AI_UPSTREAM_ERROR');
  }
}
