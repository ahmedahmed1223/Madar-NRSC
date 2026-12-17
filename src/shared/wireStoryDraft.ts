export function wireWordCount(text: string): number {
  return (text.match(/[^\s]+/gu) ?? []).filter(word => /[\p{L}\p{N}]/u.test(word)).length;
}

/** Start with complete source sentences only; never pad a short agency item or invent details. */
export function prepareWireScript(text: string): string {
  const source = text.replace(/\s+/g, ' ').trim();
  if (wireWordCount(source) <= 80) return source;
  const sentences = source.match(/(?:[^.!؟!?؛]|[.](?=\d))+(?:[.!؟!?؛]+|$)(?:["»”])?/gu) ?? [];
  let result = '';
  for (const sentence of sentences) {
    const choice = [result, sentence.trim()].filter(Boolean).join(' ');
    if (wireWordCount(choice) > 80) break;
    result = choice;
    if (wireWordCount(result) >= 65) break;
  }
  return result.trim() || source.split(/\s+/u).slice(0, 70).join(' ') + '…';
}

export function appendWireScript(current: string, addition: string): string {
  return current.trim() ? current + '\n\n' + addition.trim() : addition.trim();
}
