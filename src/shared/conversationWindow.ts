const historyCapacity = 8000;

export function withPinnedCorrection(text: string, pinned: string, history: ReturnType<typeof recentConversation>, allowed: boolean) {
  const correction = pinned.trim();
  if (!allowed || !correction || text.includes(correction) ||
      history.some(message => message.role === 'user' && message.content.includes(correction))) return text;
  return text + '\n\nتصحيح مرجعي من المستخدم\n' + correction;
}


// Keep a visible, reviewable excerpt of an oversized last exchange rather than
// silently dropping the whole conversation. Never split a surrogate pair.
function historyExcerpt(text: string, limit: number) {
  if (text.length <= limit) return text;
  const marker = '\n[… اختُصر جزء من الرسالة …]\n';
  const head = Math.floor((limit - marker.length) / 2);
  return text.slice(0, head).replace(/[\uD800-\uDBFF]$/, '') + marker
    + text.slice(-(limit - marker.length - head)).replace(/^[\uDC00-\uDFFF]/, '');
}

export function recentConversation(history: readonly { input: string; output: string; state: string }[]) {
  const messages: { role: 'user' | 'assistant'; content: string }[] = [];
  let remaining = historyCapacity;
  for (const item of history.filter(turn => turn.state === 'complete' && turn.output).slice(-8).reverse()) {
    const length = item.input.length + item.output.length;
    if (length > remaining && messages.length) break;
    const inputLimit = Math.min(item.input.length, Math.max(2000, remaining - item.output.length));
    const question = historyExcerpt(item.input, inputLimit);
    const answer = historyExcerpt(item.output, remaining - question.length);
    messages.unshift({ role: 'user', content: question }, { role: 'assistant', content: answer });
    if (length >= remaining) break;
    remaining -= length;
  }
  return messages;
}
