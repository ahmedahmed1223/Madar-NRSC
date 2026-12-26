import { plainText, WORDS_PER_SECOND } from './bulletins';
import { anchorScriptWords } from './presenterTiming';
import type { OgrafInstance } from './ografInstances';

// Editorial alignment only. Keep script text and reading metadata out of device deliveries.
export function scriptCues(script: string, wpm?: number) {
  const speed = wpm && Number.isInteger(wpm) && wpm >= 60 && wpm <= 300 ? wpm / 60 : WORDS_PER_SECOND;
  const lines = plainText(script.replace(/<br\s*\/?>|<\/p>/gi, '\n')).replace(/\[[^\]]*\]/g, ' ')
    .split(/(?:[\r\n]+|(?<=[؟!….])\s+)/u).map(text => text.trim()).filter(Boolean);
  let words = 0;
  return lines.map((text, index) => {
    let stamp = 0;
    for (const ch of text) stamp = (Math.imul(31, stamp) + ch.codePointAt(0)!) >>> 0;
    const anchor = { index, words, stamp };
    const startMs = Math.round(words * 1000 / speed);
    words += anchorScriptWords(text);
    return { text, anchor, startMs };
  });
}

export function anchorIssue(items: readonly OgrafInstance[], lines: ReturnType<typeof scriptCues>) {
  return items.some(item => {
    const a = item.scriptAnchor;
    if (!a || item.hidden) return false;
    const current = lines[a.index]?.anchor;
    return item.startMs === undefined || current?.words !== a.words || current.stamp !== a.stamp;
  }) ? 'تغيّر نص المذيع. راجع جملة دخول الجرافيك أو افصل ارتباطها قبل الاعتماد.' : null;
}
