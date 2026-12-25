import { Check, Copy } from 'lucide-react';
import { Fragment, memo, useEffect, useState, type ReactNode } from 'react';
import { copyTextToClipboard } from '../../services/clipboard';
import './AiFormattedAnswer.css';

// Only supported formatting becomes React elements. HTML, links and image syntax remain inert text.
export interface AiAnswerReference {
  end: number;
  badge: ReactNode;
}

// The caller validates the source metadata. Never parse Markdown links, HTML,
// images or references out of model-generated text. Offsets are UTF-16 in the
// original (not newline-normalized) answer.
function inline(text: string, references: readonly AiAnswerReference[] = [], start = 0): ReactNode {
  const tokens = text.split(/(`[^`\r\n]+`|\*\*[^*\r\n]+\*\*|\*[^*\s\r\n][^*\r\n]*\*)/g);
  let offset = start;
  let cursor = 0;
  const output = tokens.map((value, index) => {
    const tokenStart = offset;
    offset += value.length;
    const badges: AiAnswerReference[] = [];
    while (cursor < references.length && references[cursor].end <= offset) badges.push(references[cursor++]);
    if (index % 2 === 0) {
      let from = 0;
      const parts = badges.map(({ end, badge }, badgeIndex) => {
        const to = Math.max(from, end - tokenStart);
        const excerpt = value.slice(from, to).replace(/\r\n?/g, '\n');
        from = to;
        return <Fragment key={badgeIndex}>{excerpt}{badge}</Fragment>;
      });
      return <Fragment key={index}>{parts}{value.slice(from).replace(/\r\n?/g, '\n')}</Fragment>;
    }
    // A source ending inside markup is displayed after its formatted token,
    // rather than breaking the token or polluting literal code.
    const formatted = value.startsWith('`') ? <code dir="ltr">{value.slice(1, -1)}</code>
      : value.startsWith('**') ? <strong>{value.slice(2, -2)}</strong>
      : <em>{value.slice(1, -1)}</em>;
    return <Fragment key={index}>{formatted}{badges.map(item => item.badge)}</Fragment>;
  });
  return <>{output}{references.slice(cursor).map(item => item.badge)}</>;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [status, setStatus] = useState<'copied' | 'failed'>();
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(undefined), 2600);
    return () => window.clearTimeout(timer);
  }, [status, code]);
  return <div className="aiw-answer-code">
    <div>
      <bdi dir="ltr">{language || 'كود'}</bdi>
      <button type="button" disabled={!code} onClick={async event => {
        setStatus(await copyTextToClipboard(code, event.currentTarget) ? 'copied' : 'failed');
      }}>
        {status === 'copied' ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
        <span aria-live="polite">{status === 'copied' ? 'تم النسخ' : status === 'failed' ? 'تعذّر النسخ، حاول مجددًا' : 'نسخ الكود'}</span>
      </button>
    </div>
    <pre dir="ltr" tabIndex={0} aria-label="الكود"><code>{code}</code></pre>
  </div>;
}

const heading = /^ {0,3}(#{1,6})\s+(.+)$/;
const list = /^ {0,3}(?:[-*+•]|(\d{1,6})[.)])\s+(.+)$/;
const rule = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const quote = /^ {0,3}>\s?(.*)$/;
const fence = /^ {0,3}```([^`]*)$/;
const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());

function tableHeader(line: string, divider?: string) {
  if (!line.includes('|') || !divider?.includes('|')) return;
  const headers = cells(line);
  const columns = cells(divider);
  if (headers.length > 1 && headers.length === columns.length && columns.every(cell => /^:?-{3,}:?$/.test(cell))) return headers;
}

export const AiFormattedAnswer = memo(function AiFormattedAnswer({
  text, references = [],
}: { text: string; references?: readonly AiAnswerReference[] }) {
  // Retain original line offsets for citations in CRLF or mixed newline input.
  const pieces = text.split(/(\r\n|\r|\n)/);
  const lines: string[] = [];
  const lineStarts: number[] = [];
  let offset = 0;
  for (let n = 0; n < pieces.length; n += 2) {
    lineStarts.push(offset);
    lines.push(pieces[n]);
    offset += pieces[n].length + (pieces[n + 1]?.length ?? 0);
  }
  const blocks: ReactNode[] = [];
  let referenceIndex = 0;
  const takeReferences = (endLine: number) => {
    const start = referenceIndex;
    const end = lineStarts[endLine] ?? text.length;
    while (referenceIndex < references.length && references[referenceIndex].end <= end) referenceIndex++;
    return references.slice(start, referenceIndex);
  };
  const addBlock = (node: ReactNode, start: number, end: number) => {
    blocks.push(node);
    const attached = takeReferences(end);
    if (attached.length) blocks.push(<div className="aiw-answer-references" key={'refs-' + start}>{attached.map(item => item.badge)}</div>);
  };
  for (let i = 0; i < lines.length;) {
    const start = i;
    const line = lines[i++];
    if (!line.trim()) continue;

    const opening = fence.exec(line);
    if (opening) {
      const language = opening[1].trim().split(/\s/)[0].slice(0, 30);
      while (i < lines.length && !/^ {0,3}```\s*$/.test(lines[i])) i++;
      const code = lines.slice(start + 1, i).join('\n');
      if (i < lines.length) i++;
      addBlock(<CodeBlock key={start} language={language} code={code} />, start, i);
      continue;
    }
    const title = heading.exec(line);
    if (title) {
      const Tag = title[1].length === 1 ? 'h2' : title[1].length === 2 ? 'h3' : 'h4';
      addBlock(<Tag key={start} dir="auto">{inline(title[2])}</Tag>, start, i);
      continue;
    }
    if (rule.test(line)) { addBlock(<hr key={start} />, start, i); continue; }
    if (quote.test(line)) {
      const quoted = [quote.exec(line)![1]];
      while (i < lines.length && quote.test(lines[i])) quoted.push(quote.exec(lines[i++])![1]);
      addBlock(<blockquote key={start} dir="auto">{inline(quoted.join('\n').trim())}</blockquote>, start, i);
      continue;
    }
    const first = list.exec(line);
    if (first) {
      const items = [first[2]];
      while (i < lines.length) {
        const next = list.exec(lines[i]);
        if (!next || Boolean(first[1]) !== Boolean(next[1])) break;
        items.push(next[2]);
        i++;
      }
      const children = items.map((item, row) => <li dir="auto" key={row}>{inline(item)}</li>);
      addBlock(first[1] ? <ol key={start} start={Number(first[1])}>{children}</ol> : <ul key={start}>{children}</ul>, start, i);
      continue;
    }
    const headers = tableHeader(line, lines[i]);
    if (headers) {
      i++;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|')) {
        const row = cells(lines[i]);
        if (row.length !== headers.length) break;
        rows.push(row);
        i++;
      }
      addBlock(<div className="aiw-answer-table" key={start} role="region" aria-label="جدول الإجابة" tabIndex={0}>
        <table>
          <thead><tr>{headers.map((value, column) => <th scope="col" dir="auto" key={column}>{inline(value)}</th>)}</tr></thead>
          <tbody>{rows.map((row, index) => <tr key={index}>{row.map((value, column) =>
            <td dir="auto" key={column}>{inline(value)}</td>)}</tr>)}</tbody>
        </table>
      </div>, start, i);
      continue;
    }
    while (i < lines.length && lines[i].trim() && !heading.test(lines[i]) && !list.test(lines[i]) && !rule.test(lines[i]) && !quote.test(lines[i]) &&
      !fence.test(lines[i]) && !tableHeader(lines[i], lines[i + 1])) i++;
    const raw = text.slice(lineStarts[start], lineStarts[i - 1] + lines[i - 1].length);
    blocks.push(<p key={start} dir="auto">{inline(raw, takeReferences(i), lineStarts[start])}</p>);
  }
  const remaining = references.slice(referenceIndex);
  if (remaining.length) blocks.push(<div className="aiw-answer-references" key="remaining-refs">{remaining.map(item => item.badge)}</div>);
  return <div className="aiw-answer">{blocks}</div>;
});
