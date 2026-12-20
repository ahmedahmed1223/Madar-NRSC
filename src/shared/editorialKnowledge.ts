import { z } from 'zod';
import type { EditorialIdea } from './editorialIdeaBank';

export const knowledgeNames = { claim: 'تحقق من ادعاء', explainer: 'اشرح لي', metrics: 'مؤشرات وأرقام' };
export type KnowledgeKind = keyof typeof knowledgeNames;
const field = (limit: number) => z.string().trim().min(1).max(limit).refine(text => !/[<>\u0000-\u001f\u007f]/u.test(text));
const points = z.array(field(420)).min(1).max(8);
const references = z.array(z.strictObject({
  label: field(120),
  url: field(1024).refine(value => {
    try {
      const url = new URL(value);
      return /^https?:\/\//i.test(value) && !url.username && !url.password && !!url.hostname;
    } catch { return false; }
  }),
})).min(1).max(8);

export const knowledgeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('claim'), claim: field(420), conclusion: field(420), evidence: points, references }),
  z.strictObject({ kind: z.literal('explainer'), question: field(420), axes: points, references }),
  z.strictObject({ kind: z.literal('metrics'), indicators: z.array(z.strictObject({
    name: field(120), value: field(60).refine(text => /\p{N}/u.test(text)), unit: field(60), period: field(120),
  })).min(1).max(8), references }),
]);
export type EditorialKnowledge = z.infer<typeof knowledgeSchema>;
export const knowledgeLinksSchema = z.array(z.strictObject({
  domain: z.enum(['news', 'programmes']), id: z.string().regex(/^idea-[0-9a-f]{64}$/), version: z.number().int().positive(),
})).max(12).refine(rows => new Set(rows.map(ref => ref.id)).size === rows.length);
export type KnowledgeLink = z.infer<typeof knowledgeLinksSchema>[number];

export function blankKnowledge(kind: KnowledgeKind): EditorialKnowledge {
  const references = [{ label: '', url: '' }];
  if (kind === 'claim') return { kind, claim: '', conclusion: '', evidence: [''], references };
  if (kind === 'explainer') return { kind, question: '', axes: [''], references };
  return { kind, indicators: [{ name: '', value: '', unit: '', period: '' }], references };
}

/** Never turn a disputed claim into a standalone fact or read source URLs on air. */
export function knowledgeLines(value: EditorialKnowledge): string[] {
  switch (value.kind) {
    case 'claim': return [`الادعاء: ${value.claim} — نتيجة التحقق: ${value.conclusion}`, ...value.evidence.map(line => 'الدليل: ' + line)];
    case 'explainer': return [value.question, ...value.axes];
    case 'metrics': return value.indicators.map(row => `${row.name}: ${row.value} ${row.unit} (${row.period})`);
  }
}

export function canInsertKnowledge(idea: EditorialIdea): idea is EditorialIdea & { knowledge: EditorialKnowledge } {
  return !!idea.knowledge && idea.status === 'accepted' && (!idea.source || idea.source.version === idea.source.reviewedVersion);
}
