import { Check, Copy } from 'lucide-react';
import { memo, useEffect, useState, type ReactNode } from 'react';
import { copyTextToClipboard } from '../../services/clipboard';
import './AiFormattedAnswer.css';

// Only supported formatting becomes React elements. HTML, links and image syntax remain inert text.
function inline(text: string): ReactNode {
  const tokens = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\s\n][^*\n]*\*)/g);
  return tokens.map((value, index) => {
    if (index % 2 === 0) return value;
    if (value.startsWith('`')) return <code key={index} dir="ltr">{value.slice(1, -1)}</code>;
    if (value.startsWith('**')) return <strong key={index}>{value.slice(2, -2)}</strong>;
    return <em key={index}>{value.slice(1, -1)}</em>;
  });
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

export const AiFormattedAnswer = memo(function AiFormattedAnswer({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  for (let i = 0; i < lines.length;) {
    const start = i;
    const line = lines[i++];
    if (!line.trim()) continue;

    const opening = fence.exec(line);
    if (opening) {
      const language = opening[1].trim().split(/\s/)[0].slice(0, 30);
      while (i < lines.length && !/^ {0,3}```\s*$/.test(lines[i])) i++;
      blocks.push(<CodeBlock key={start} language={language} code={lines.slice(start + 1, i).join('\n')} />);
      if (i < lines.length) i++;
      continue;
    }
    const title = heading.exec(line);
    if (title) {
      const Tag = title[1].length === 1 ? 'h2' : title[1].length === 2 ? 'h3' : 'h4';
      blocks.push(<Tag key={start} dir="auto">{inline(title[2])}</Tag>);
      continue;
    }
    if (rule.test(line)) { blocks.push(<hr key={start} />); continue; }
    if (quote.test(line)) {
      const quoted = [quote.exec(line)![1]];
      while (i < lines.length && quote.test(lines[i])) quoted.push(quote.exec(lines[i++])![1]);
      blocks.push(<blockquote key={start} dir="auto">{inline(quoted.join('\n').trim())}</blockquote>);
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
      blocks.push(first[1] ? <ol key={start} start={Number(first[1])}>{children}</ol> : <ul key={start}>{children}</ul>);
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
      blocks.push(<div className="aiw-answer-table" key={start} role="region" aria-label="جدول الإجابة" tabIndex={0}>
        <table>
          <thead><tr>{headers.map((value, column) => <th scope="col" dir="auto" key={column}>{inline(value)}</th>)}</tr></thead>
          <tbody>{rows.map((row, index) => <tr key={index}>{row.map((value, column) =>
            <td dir="auto" key={column}>{inline(value)}</td>)}</tr>)}</tbody>
        </table>
      </div>);
      continue;
    }
    while (i < lines.length && lines[i].trim() && !heading.test(lines[i]) && !list.test(lines[i]) && !rule.test(lines[i]) && !quote.test(lines[i]) &&
      !fence.test(lines[i]) && !tableHeader(lines[i], lines[i + 1])) i++;
    blocks.push(<p key={start} dir="auto">{inline(lines.slice(start, i).join('\n'))}</p>);
  }
  return <div className="aiw-answer">{blocks}</div>;
});
