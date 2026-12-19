import { plainText } from './newsWorkflow';
import { wordDiff } from './textDiff';

export type AiReviewMode =
  | 'TV_REWRITE'
  | 'PROOFREAD'
  | 'HEADLINES'
  | 'ANCHOR_LEAD'
  | 'IDEAS'
  | 'QUESTIONS'
  | 'GUESTS'
  | 'BROADCAST_FORMAT'
  | 'PROMPTER_POLISH'
  | 'LOWER_THIRDS'
  | 'CLAIM_DIFF'
  | 'HANDOVER_BRIEF';
import type { aiServiceProviders } from './aiServicePreferences';

export type AiProviderId = (typeof aiServiceProviders)[number] | 'google-account';
export type CopilotWorkspace = 'newsroom' | 'programmes';
export type AiEditorPatch = { title?: string; shortTitle?: string; summary?: string; content?: string };

export interface CopilotClaimContext {
  claims: string[];
  sources: { wireId: string; source: string; excerpts: string[] }[];
}

interface RequestInput extends AiEditorPatch {
  mode: AiReviewMode;
  provider: AiProviderId | '';
  localOnly: boolean;
  tone?: string;
  instruction?: string;
  targetSeconds?: number;
  formatCode?: 'VO' | 'SOT' | 'VOSOT' | 'PKG';
  claimContext?: CopilotClaimContext;
  /** Prompter polish only: 'full' asks for complete vowelisation instead of the selective default. */
  diacritics?: 'full';
}

export const copilotBodyLimit = 12_000;

/** Only the selected operation's disclosure fields become eligible to leave the browser. */
export function buildCopilotRequest(input: RequestInput) {
  const { mode, provider, localOnly, tone } = input;
  if (!provider || localOnly) return null;
  const title = (input.title || '').trim().slice(0, 500);
  const content = plainText(input.content || '').slice(0, copilotBodyLimit);
  const basic = { mode, provider };
  if (mode === 'IDEAS' || mode === 'QUESTIONS' || mode === 'GUESTS') return { ...basic, title, content };

  const instruction = (input.instruction || '').trim().slice(0, 800);
  const edit = { ...basic, ...(instruction ? { instruction } : {}) };
  if (mode === 'PROMPTER_POLISH' && input.diacritics === 'full') return { ...edit, content, diacritics: 'full' as const };
  if (mode === 'PROOFREAD' || mode === 'PROMPTER_POLISH') return { ...edit, content };

  const summary = plainText(input.summary || '').slice(0, 2000);
  const context = { ...edit, title, ...(tone ? { tone } : {}) };
  if (mode === 'TV_REWRITE') return { ...context, summary, content };
  if (mode === 'BROADCAST_FORMAT') {
    return {
      ...context,
      summary,
      content,
      ...(input.formatCode ? { formatCode: input.formatCode } : {}),
      ...(typeof input.targetSeconds === 'number' && Number.isFinite(input.targetSeconds)
        ? { targetSeconds: Math.max(10, Math.min(300, Math.round(input.targetSeconds))) }
        : {}),
    };
  }
  if (mode === 'LOWER_THIRDS') return { ...edit, title, summary, content };
  if (mode === 'CLAIM_DIFF') return { ...basic, title, ...(input.claimContext ? { claimContext: input.claimContext } : {}) };
  if (mode === 'HANDOVER_BRIEF') return { ...basic, title, summary, content };
  return summary ? { ...context, summary } : { ...context, content: content.slice(0, 1600) };
}

const FIELDS = ['title', 'shortTitle', 'summary', 'content'] as const;
export function copilotTextChanges(before: AiEditorPatch, patch: AiEditorPatch) {
  return FIELDS.flatMap(field => {
    if (!patch[field]) return [];
    const original = field === 'content' ? plainText(before[field] || '') : before[field] || '';
    const proposed = field === 'content' ? plainText(patch[field]) : patch[field];
    const runs = wordDiff(original, proposed);
    return runs.some(run => run.kind !== 'same') ? [{ field, runs }] : [];
  });
}
