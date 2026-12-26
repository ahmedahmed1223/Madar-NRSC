import { plainText } from '../../shared/newsWorkflow';
import { sourceCopy } from './sourcePolicy';

export type SourceFragment = { label:string; copy:string };

function fragments(label:string,lines:string[]) {
  const output:SourceFragment[] = [];
  const text:string[] = [];
  function emit() {
    if (!text.length) return;
    const suffix = output.length ? ' · ' + (output.length+1) : '';
    output.push({label:label.slice(0,94-suffix.length)+suffix,copy:text.join('\n')});
    text.length = 0;
  }
  for (const line of lines) {
    if (!line.trim()) continue;
    if (line.length > 32_000) throw Error('قسّم النص الطويل إلى فقرات أقصر.');
    const clean = plainText(line);
    for (let at=0;at<clean.length;) {
      const end = clean.length-at > 6000 ? clean.lastIndexOf(' ',at+6000) : clean.length;
      if (end <= at) throw Error('قسّم النص إلى جمل أقصر.');
      for (const part of sourceCopy(clean.slice(at,end)).split('\n')) {
        if (text.length >= 12) emit();
        text.push(part);
      }
      at = end + 1;
    }
  }
  emit();
  return output;
}

function feed(text:string) {
  // XML is inert. Reject external entities, stylesheets and document types
  // before parsing. Never mount a parsed node in the editor.
  if (/<!\s*(?:DOCTYPE|ENTITY)|<\?xml-stylesheet/i.test(text)) throw Error('اختر موجزًا دون مستندات خارجية أو كيانات.');
  const doc = new DOMParser().parseFromString(text,'application/xml');
  if (doc.getElementsByTagName('parsererror').length || !['rss','RDF','feed'].includes(doc.documentElement.localName)) {
    throw Error('تعذّرت قراءة موجز RSS أو Atom.');
  }
  const entries = Array.from(doc.getElementsByTagNameNS('*',doc.documentElement.localName === 'feed' ? 'entry' : 'item'));
  if (entries.length > 200) throw Error('اختر موجزًا حتى ٢٠٠ مادة.');
  return entries.flatMap((entry,i) => {
    const field = (key:string) => Array.from(entry.children).find(child => child.localName === key)?.textContent?.trim();
    const title = plainText((field('title') ?? '').slice(0,500));
    const body = field('description') || field('summary') || field('content') || field('encoded') || title;
    return fragments(title || 'مادة ' + (i+1),[body]);
  });
}

function subtitleLines(text:string) {
  const stamp = /^(?:\d{1,3}:)?[0-5]\d:[0-5]\d[.,]\d{3}\s+-->\s+(?:\d{1,3}:)?[0-5]\d:[0-5]\d[.,]\d{3}(?:\s|$)/;
  return text.split(/\n[ \t]*\n+/).flatMap(block => {
    const lines = block.trim().split('\n');
    if (/^(NOTE|WEBVTT|STYLE|REGION)(?:\s|$)/.test(lines[0])) return [];
    const at = lines.findIndex(row => stamp.test(row.trim()));
    return at === 0 || at === 1 ? [lines.slice(at+1).join(' ')] : [];
  });
}

function transcriptLines(value:unknown):string[] {
  const item = value as {transcript?:unknown;segments?:unknown;text?:unknown};
  const transcript = item?.transcript ?? item;
  const list = (transcript as {segments?:unknown})?.segments ?? transcript;
  if (Array.isArray(list) && list.every(row => typeof row?.text === 'string')) return list.map(row => row.text);
  const text = typeof list === 'string' ? list : (list as {text?:unknown})?.text;
  if (typeof text === 'string') return text.split('\n');
  throw Error('اختر تفريغًا بنصّ text أو مقاطع segments. لجدول JSON استخدم «استيراد بيانات».');
}

export async function readSourceFile(file:File,signal:AbortSignal) {
  if (!file.size) throw Error('الملف فارغ.');
  const ext = file.name.split('.').pop()?.toLowerCase();
  let rows:SourceFragment[];
  if (ext === 'pdf') {
    const pages = await (await import('./pdfSource')).pdfPages(file,signal);
    rows = pages.flatMap((text,i) => fragments(file.name.slice(0,70)+' · ص '+(i+1),[text]));
  } else {
    if (file.size > 1_000_000) throw Error('اختر ملفًا نصيًا حتى ميغابايت واحد.');
    const text = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()).replace(/\r\n?/g,'\n');
    signal.throwIfAborted();
    if (!text.trim() || text.includes('\0')) throw Error('اختر نصًا بترميز UTF-8.');
    switch (ext) {
      case 'xml': case 'rss': case 'atom': rows = feed(text); break;
      case 'srt': case 'vtt': rows = fragments(file.name,subtitleLines(text)); break;
      case 'json': rows = fragments(file.name,transcriptLines(JSON.parse(text))); break;
      case 'txt': rows = fragments(file.name,text.split('\n')); break;
      default: throw Error('صيغة المصدر غير مدعومة.');
    }
  }
  if (!rows.length) throw Error('لا يوجد نص قابل للاستخراج. الملفات المصوّرة تحتاج إلى تفريغ نصي.');
  if (rows.length > 500) throw Error('اختر مقتطفًا أصغر من هذا الملف.');
  return rows;
}
