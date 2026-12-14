import { useId, useRef, useState, type ReactNode } from 'react';
import { Bold, Eye, Heading2, Italic, List, ListOrdered, Pencil } from 'lucide-react';
import { PERSONAL_NOTE_BODY_LIMIT } from '../../shared/personalWorkspace';

function inline(line: string) {
  return line.split(/(\*\*[^*\n]+\*\*|_[^_\n]+_)/g).map((part, i) => part.startsWith('**') && part.endsWith('**')
    ? <strong key={i}>{part.slice(2, -2)}</strong> : part.length > 2 && part.startsWith('_') && part.endsWith('_')
      ? <em key={i}>{part.slice(1, -1)}</em> : part);
}

export function NoteText({ text, className = '' }: { text: string; className?: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length;) {
    const start = i;
    const line = lines[i++];
    const list = /^- /.test(line) ? 'ul' : /^\d+\. /.test(line) ? 'ol' : null;
    if (list) {
      const pattern = list === 'ul' ? /^- / : /^\d+\. /;
      while (i < lines.length && pattern.test(lines[i])) i++;
      const ListTag = list;
      blocks.push(<ListTag key={start} className={'ps-6 ' + (list === 'ul' ? 'list-disc' : 'list-decimal')}>
        {lines.slice(start, i).map((row, n) => <li key={n}>{inline(row.replace(pattern, ''))}</li>)}
      </ListTag>);
    } else if (line.startsWith('## ')) blocks.push(<h3 key={start} className="font-bold">{inline(line.slice(3))}</h3>);
    else blocks.push(<p key={start}>{line ? inline(line) : <br />}</p>);
  }
  return <div dir="auto" className={'whitespace-pre-wrap [overflow-wrap:anywhere] ' + className}>{blocks}</div>;
}

const tools = [
  { name: 'عريض', icon: Bold, marker: '**' }, { name: 'مائل', icon: Italic, marker: '_' },
  { name: 'عنوان فرعي', icon: Heading2, marker: '## ' }, { name: 'قائمة نقطية', icon: List, marker: '- ' },
  { name: 'قائمة مرقمة', icon: ListOrdered, marker: '1. ' },
];
export function NoteTextEditor({ body, expanded, onChange, inputClass }: {
  body: string; expanded: boolean; onChange(value: string): void; inputClass: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const [preview, setPreview] = useState(false);
  function format(marker: string) {
    const input = ref.current;
    if (!input) return;
    const a = input.selectionStart;
    let b = input.selectionEnd;
    const inlineStyle = marker === '**' || marker === '_';
    const start = inlineStyle ? a : body.slice(0, a).lastIndexOf('\n') + 1;
    if (!inlineStyle) {
      if (b > a && body[b - 1] === '\n') b--;
      const end = body.indexOf('\n', b);
      b = end < 0 ? body.length : end;
    }
    const selected = body.slice(start, b);
    const formatted = inlineStyle ? marker + (selected || 'نص') + marker : selected.split('\n').map((line, index) =>
      (marker === '1. ' ? (index + 1) + '. ' : marker) + line.replace(/^(?:## |- |\d+\. )/, '')).join('\n');
    const next = body.slice(0, start) + formatted + body.slice(b);
    if (next.length > PERSONAL_NOTE_BODY_LIMIT) return;
    onChange(next);
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(inlineStyle ? start + marker.length : start + formatted.length,
        start + formatted.length - (inlineStyle ? marker.length : 0));
    });
  }
  return <div className="space-y-1">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <label htmlFor={id} className="text-sm font-semibold">نص الملاحظة</label>
      <button type="button" aria-pressed={preview} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-blue-800 hover:bg-blue-50 pointer-fine:min-h-9" onClick={() => setPreview(!preview)}>
        {preview ? <Pencil className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
        {preview ? 'العودة للكتابة' : 'معاينة التنسيق'}
      </button>
    </div>
    {!preview && <div role="group" aria-label="أدوات التنسيق" className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
      {tools.map(({ name, icon: Icon, marker }) => <button key={marker} type="button" aria-label={name} title={name}
        className="grid size-11 place-items-center rounded-md text-slate-700 transition-colors hover:bg-white hover:text-blue-800 focus-visible:outline-2 pointer-fine:size-9"
        onMouseDown={event => event.preventDefault()} onClick={() => format(marker)}><Icon size={17} /></button>)}
    </div>}
    {preview ? <section aria-label="معاينة نص الملاحظة" className={`rounded-lg border border-slate-200 p-3 leading-7 ${expanded ? 'min-h-96' : 'min-h-32'}`}>
      <NoteText text={body || 'الملاحظة فارغة'} />
    </section> : <textarea id={id} ref={ref} dir="auto" className={inputClass + ' min-h-32 resize-y leading-relaxed'}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.ctrlKey || event.metaKey) {
          const key = event.key.toLowerCase();
          if (key === 'b' || key === 'i') { event.preventDefault(); format(key === 'b' ? '**' : '_'); }
          return;
        }
        const input = event.currentTarget;
        const cursor = input.selectionStart;
        if (event.key !== 'Enter' || event.shiftKey || input.selectionEnd !== cursor) return;
        const start = body.slice(0, cursor).lastIndexOf('\n') + 1;
        const prefix = /^(-|\d{1,5}\.) (.*)$/.exec(body.slice(start, cursor));
        if (!prefix) return;
        const endOfLine = cursor === body.length || body[cursor] === '\n';
        const empty = !prefix[2].trim() && endOfLine;
        const insert = empty ? '' : '\n' + (prefix[1] === '-' ? '-' : (parseInt(prefix[1], 10) + 1) + '.') + ' ';
        const from = empty ? start : cursor;
        const next = body.slice(0, from) + insert + body.slice(cursor);
        event.preventDefault();
        if (next.length > PERSONAL_NOTE_BODY_LIMIT) return;
        onChange(next);
        requestAnimationFrame(() => input.setSelectionRange(from + insert.length, from + insert.length));
      }} rows={expanded ? 15 : 6} value={body} maxLength={PERSONAL_NOTE_BODY_LIMIT} onChange={event => onChange(event.target.value)} />}
  </div>;
}
