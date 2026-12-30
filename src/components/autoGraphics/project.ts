import { z } from 'zod';
import { mapImageSchema } from './mapImage';
import { mapBounds } from './mapCoordinates';
import { slideStyles, splitSlideLines } from './slideStyle';
import { photoSchema } from './photo';

const digits = (text: string) => text.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) & 15));
export function amount(raw: string) {
  const text = digits(raw.trim()).replace('٫', '.');
  if (!/^(?:\d+|\d{1,3}(?:[٬,]\d{3})+)(?:\.\d{1,4})?$/.test(text)) return NaN;
  return Number(text.replace(/[٬,]/g, ''));
}
export const formatNumber = (n: number) => n.toLocaleString('ar-EG', { maximumFractionDigits: 4 });
const point = z.object({
  name: z.string().trim().min(1).max(32),
  value: z.string().max(24).refine(s => amount(s) <= 1e12),
});
export const sceneKinds = {
  photo: 'صورة متحركة', text: 'نص متحرك',
  intro: 'الافتتاح', bars: 'المقارنة', rank: 'الترتيب', trend: 'الاتجاه',
  figure: 'رقم بارز', quote: 'اقتباس', event: 'محطة زمنية', result: 'النتيجة', end: 'ختام', map:'خريطة',
};
export const shotSchema = z.object({
  kind: z.enum(['intro', 'bars', 'rank', 'trend', 'figure', 'quote', 'event', 'result', 'end','map','photo','text']),
  photo: photoSchema.optional(),
  markers:z.array(z.object({ x:z.number().min(0).max(1), y:z.number().min(0).max(1), label:z.string().trim().min(1).max(28) })).max(8).optional(),
  heading: z.string().max(96), text: z.string().max(300),
  seconds: z.number().int().min(1).max(90), caption: z.string().max(150).optional(),
});
export type Shot = z.infer<typeof shotSchema>;
const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i);
export const projectSchema = z.object({
  tablePending: z.boolean().optional(),
  typeface: z.enum(['classic', 'madar', 'serif']).optional(),
  colors: z.strictObject({ accent: hexColor.optional(), secondary: hexColor.optional() }).optional(),
  slideStyle: z.enum(slideStyles).optional(),
  map: mapImageSchema.optional(),
  bounds:mapBounds.optional(),
  shots: z.array(shotSchema).min(1).max(24).optional(),
  storyboard: z.object({ text: z.string().max(6000), source: z.string().max(94), kind: z.enum(['quote','event','end']) }).optional(),
  aspect: z.enum(['16:9','9:16','1:1','4:5']).optional(),
  captions: z.boolean().optional(),
  voiceLevel: z.number().min(0).max(100).optional(),
  voiceStart: z.number().int().min(0).max(89).optional(),
  voiceSpeed: z.number().min(0.75).max(1.25).optional(),
  audioCredit: z.string().max(240).optional(),
  dictionary: z.string().max(2400).optional(),
  motion: z.enum(['still','gentle','normal']).optional(),
  fade: z.boolean().optional(),
  version: z.literal(1), title: z.string().trim().min(1).max(72), source: z.string().trim().min(1).max(94),
  prompt: z.string().max(1000), duration: z.number().int().min(6).max(90), rows: z.array(point).min(2).max(6),
  style: z.enum(['sea', 'plum', 'blue']), script: z.string().max(1500), volume: z.number().min(0).max(100),
  duck: z.boolean(), sample: z.boolean(), intro: z.string().max(60), outro: z.string().max(60),
}).refine(p=>!p.tablePending || (p.shots && p.shots.every(s=>!['bars','rank','trend','result'].includes(s.kind))))
.refine(p => !p.shots || (Math.abs(p.shots.reduce((n, s) => n + s.seconds, 0) - p.duration) < 0.001 &&
  p.shots.every(s => (s.kind === 'photo') === !!s.photo) &&
  (!p.shots.some(s => s.kind === 'map') || !!p.map)));
export type Project = z.infer<typeof projectSchema>;
export const sample: Project = {
  version: 1, title: 'زيارات المكتبة العامة', source: 'سجل المكتبة', sample: true,
  prompt: 'قارن زيارات المكتبة العامة في ١٥ ثانية، ثم اختم بنسبة التغيير.',
  duration: 15, rows: [{ name: 'كانون الثاني', value: '١٢٠٠' }, { name: 'شباط', value: '١٨٠٠' }],
  style: 'sea', script: '', volume: 25, duck: true, intro: '', outro: '',
};
export function summary(rows: Project['rows']) {
  const first = amount(rows[0].value);
  const last = amount(rows[rows.length - 1].value);
  if (last === first) return 'دون تغيير';
  if (!first) return 'زيادة بمقدار ' + formatNumber(last);
  const delta = Math.abs(last - first) / first * 100;
  return (last > first ? 'زيادة ' : 'انخفاض ') + (delta < 0.01 ? 'أقل من ٠٫٠١' : formatNumber(+delta.toFixed(2))) + '٪';
}
export function narrative(p: Project) {
  if (p.shots) return p.shots.map(s => captionFor(p, s)).join('. ');
  return p.title + '. ' + p.rows.map(r => r.name + '، ' + formatNumber(amount(r.value))).join('. ') +
    '. النتيجة مقارنة بالقيمة الأولى، ' + summary(p.rows) + '.';
}

export function table(input: string[][]) {
  const rows = input.filter(row => row.some(v => v.trim()));
  if (rows.length && /^(القيمة|العدد|value|count)$/i.test(rows[0][1]?.trim())) rows.shift();
  if (rows.some(row => row.length !== 2)) throw Error('استخدم عمودين فقط، الاسم ثم القيمة.');
  const result = projectSchema.shape.rows.safeParse(rows.map(([name, value]) => ({ name, value })));
  if (!result.success) throw Error('أدخل من صفّين إلى ستة صفوف بأسماء وقيم غير سالبة. راجع الفواصل وعمود الأرقام.');
  return result.data;
}
export async function readTable(file: File) {
  if (file.size > 2_000_000) throw Error('اختر ملفًا أصغر من ٢ ميغابايت.');
  if (/\.json$/i.test(file.name)) {
    try {
      const payload = JSON.parse(await file.text());
      const list = payload?.data ?? payload?.rows ?? payload;
      if (!Array.isArray(list) || list.length > 6) throw Error();
      return table(list.map(row => {
        const name = row?.name ?? row?.label ?? row?.['الاسم'];
        const value = row?.value ?? row?.count ?? row?.['القيمة'];
        if (typeof name !== 'string' || !['number','string'].includes(typeof value)) throw Error();
        return [name,String(value)];
      }));
    } catch { throw Error('اختر مصفوفة JSON من صفّين إلى ستة، لكل صف name وvalue. يمكن وضع المصفوفة في data أو rows.'); }
  }
  if (/\.xlsx$/i.test(file.name)) {
    const { readBulletinWorkbook } = await import('../../services/bulletinWorkbook');
    const sheet = await (await readBulletinWorkbook(file)).readSheet(0);
    if (sheet.some(r => Object.keys(r.cells).some(k => k !== 'A' && k !== 'B'))) throw Error('استخدم العمودين A وB فقط.');
    return table(sheet.map(r => [String(r.cells.A ?? ''), String(r.cells.B ?? '')]));
  }
  return table((await file.text()).trim().split(/\r?\n/).map(line => line.split(/[;\t,،]/)));
}

// Reserve one second per shot, then distribute whole seconds by largest remainder.
export function fitDuration(shots: Shot[], duration: number): Shot[] {
  if (!Number.isInteger(duration) || duration < 6 || duration > 90) throw Error('اختر مدة من ٦ إلى ٩٠ ثانية كاملة.');
  if (!shots.length || shots.length > duration) throw Error('المدة أقصر من عدد المشاهد. زِدها أو اختصر المشاهد.');
  const total = shots.reduce((n,s) => n + s.seconds, 0);
  if (total === duration) return shots;
  const weights = shots.map(s => s.seconds * (duration - shots.length));
  const seconds = weights.map(w => 1 + Math.floor(w / total));
  const left = duration - seconds.reduce((sum,s) => sum+s,0);
  weights.map((w,i) => ({ i, remainder: w % total })).sort((a,b) => b.remainder - a.remainder)
    .slice(0,left).forEach(({i}) => { seconds[i]++; });
  return shots.map((s,i) => ({ ...s, seconds: seconds[i] }));
}

const plain = (s: string) => digits(s).replace(/[\u064B-\u065F\u0640]/gu,'').replace(/[أإآ]/g,'ا').toLowerCase();
export { plain as normalizeSceneText };
const wordSeconds: Record<string,number> = {
  ست: 6, سبع: 7, ثمان: 8, ثماني: 8, تسع: 9, عشر: 10, خمسعشرة: 15, عشرين: 20, عشرون: 20,
  ثلاثين: 30, ثلاثون: 30, اربعين: 40, اربعون: 40, خمسين: 50, خمسون: 50, ستين: 60, ستون: 60,
};
const durationPattern = new RegExp('(نصف\\s+دقيقة|دقيقة\\s+ونصف|دقيقة|(?:-?\\d+(?:[.٫]\\d+)?|' +
  Object.keys(wordSeconds).join('|').replace('خمسعشرة','خمس\\s+عشرة') + ')\\s*(?:ثواني?|ثانية|دقائق|دقيقة|s\\b|ث(?=\\s|$)))', 'gu');
export function briefDuration(instruction: string, fallback: number) {
  const text = plain(instruction.replace(/«[^»]+»|"[^"]+"/g,'')).replace(/ثانيه/g,'ثانية').replace(/دقيقه/g,'دقيقة');
  const parts = [...text.matchAll(durationPattern)];
  if (!parts.length) return fallback;
  const seconds = parts.map(([part]) => {
    if (part.startsWith('دقيقة')) return part.includes('نصف') ? 90 : 60;
    if (part.startsWith('نصف')) return 30;
    const value = part.replace(/(?:ثواني?|ثانية|دقائق|دقيقة|s|ث)$/u,'').replace(/\s/g,'');
    return (wordSeconds[value] ?? Number(value.replace('٫','.'))) * (/دق/.test(part) ? 60 : 1);
  });
  const combined = seconds.length === 2 && seconds[0] === 60 && /دقيقة\s+و/.test(text);
  if (parts.length > 1 && !combined) throw Error('حدّد مدة إجمالية واحدة في السطر الأول.');
  const duration = seconds.reduce((n,s) => n+s,0);
  if (!Number.isInteger(duration) || duration < 6 || duration > 90) throw Error('اختر مدة من ٦ إلى ٩٠ ثانية كاملة.');
  return duration;
}

function requestedCharts(instruction: string): Shot['kind'][] {
  const patterns: [Shot['kind'],RegExp][] = [
    ['bars', /مقارنة|قارن|اعمدة|اشرطة/], ['rank', /رتب|ترتيب|تنازلي/],
    ['trend', /اتجاه|تطور|منحنى|خط بياني|مخطط خطي/], ['result', /نتيجة|نسبة (?:ال)?تغير|نسبة (?:ال)?تغيير/],
  ];
  return patterns.map(([kind,pattern]) => ({ kind, index: instruction.search(pattern) }))
    .filter(r => r.index >= 0).sort((a,b) => a.index - b.index).map(r => r.kind);
}

function chartShots(p: Project, kinds: Shot['kind'][]) {
  const charts = [...kinds];
  if (!charts.some(kind => kind !== 'result')) charts.unshift('bars');
  if (!charts.includes('result') && !charts.includes('rank')) charts.push('result');
  return fitDuration([{ kind: 'intro', heading: '', text: p.intro, seconds: 4 },
    ...charts.map(kind => ({ kind, heading: '', text: kind === 'result' ? p.outro : '', seconds: kind === 'result' ? 4 : 7 }))], p.duration);
}

function withTextShots(p: Project, text: string, kind: 'event'|'quote'|'end') {
  const lines = planFromText(text,kind);
  if (p.sample && lines.some(s => ['bars','rank','trend','result'].includes(s.kind))) {
    throw Error('أدخل أرقامك ومصدرها قبل استخدام الرسم أو النتيجة في النص.');
  }
  if (lines[0].kind !== 'intro') lines.unshift({ kind: 'intro', heading: '', text: '', seconds: 4 });
  return fitDuration(lines,p.duration);
}

export function storyboardPlan(p: Project): Project {
  const draft = p.storyboard;
  if (!draft?.source.trim()) throw Error('اكتب مصدر المادة ليظهر في الفيديو.');
  const shots = withTextShots(p,draft.text,draft.kind);
  const heading = shots.find(s => s.heading && !s.heading.startsWith('المحطة '))?.heading;
  const title = p.sample && p.title === sample.title ? (heading || draft.source.trim()).slice(0,72) : p.title;
  return { ...p, shots, title, source: draft.source.trim(),
    slideStyle: p.slideStyle ?? (draft.kind === 'event' ? 'chronology' : draft.kind === 'quote' ? 'quote' : 'news') };
}

// Only explicit data rows feed calculations. A missing source is left blank for review.
export function fromBrief(p: Project): Project {
  const [first, ...body] = p.prompt.trim().split(/\r?\n/);
  if (!first) throw Error('اكتب وصف الفيديو أولًا.');
  const quoted = first.match(/«([^»]+)»|"([^"]+)"/);
  const instruction = plain(first.replace(/«[^»]+»|"[^"]+"/g,''));
  const duration = briefDuration(first,p.duration);
  const charts = requestedCharts(instruction);
  const title = quoted?.[1] || quoted?.[2] || first.match(/(?:بعنوان|عن|قارن|يشرح|يوضح)\s+(.+?)(?=\s+(?:لمدة|مدته|خلال\s+[\d٠-٩]+\s+ث|ثم|في\s+[\d٠-٩])|[،,؛.]|$)/)?.[1]?.trim();
  const motion = /بدون حركة|دون حركة|حركة ثابتة/.test(instruction) ? 'still'
    : /هادئ|بطيئ|ناعمة|بهدوء/.test(instruction) ? 'gentle' : undefined;
  const aspect = /عمودي|راسي|طولي|9:16/.test(instruction) ? '9:16' : /مربع|1:1/.test(instruction) ? '1:1'
    : /4:5/.test(instruction) ? '4:5' : /افقي|عريض|16:9/.test(instruction) ? '16:9' : undefined;
  const rows: string[][] = [];
  const narrativeLines: string[] = [];
  let source = '';
  for (const raw of body) {
    const line = raw.trim();
    if (!line) continue;
    const origin = line.match(/^(?:ال)?(?:مصدر|مرجع)\s*[:=]\s*(.*)$/);
    if (origin) {
      if (source || !origin[1].trim()) throw Error('حدّد مصدرًا واحدًا واضحًا للبيانات.');
      source = origin[1].trim(); continue;
    }
    const row = line.match(/^([^|:=]+)[:=]\s*([^|:=]+)$/);
    if (row && Number.isFinite(amount(row[2]))) rows.push([row[1], row[2].trim()]);
    else narrativeLines.push(line);
  }
  const fresh = rows.length > 0;
  if (fresh && narrativeLines.some(value => !value.includes('|') && /[:=]/.test(value))) {
    throw Error('راجع القيم غير الرقمية في الجدول. افصل عنوان المشهد عن نصّه بعلامة |.');
  }
  const newContent = fresh || !!narrativeLines.length;
  const next: Project = { ...p, duration, ...(aspect && {aspect}),
    ...(motion && {motion}),
    title: title || (newContent && p.sample && p.title === sample.title ? '' : p.title),
    ...(fresh && { rows: table(rows), sample: false }),
    source: source || (newContent ? '' : p.source) };
  if (narrativeLines.length) {
    const kind = instruction.includes('اقتباس') ? 'quote' : /ملخص|خلاصة/.test(instruction) ? 'end' : 'event';
    next.shots = withTextShots(next,narrativeLines.join('\n'),kind);
    if (fresh && !next.shots.some(s => ['bars','rank','trend','result'].includes(s.kind))) {
      const [intro, ...rest] = next.shots;
      next.shots = fitDuration([intro, ...chartShots(next,charts).slice(1), ...rest],duration);
    }
  } else if (fresh || charts.length) {
    if (next.sample && p.prompt !== sample.prompt) throw Error('أضف صفّين من بياناتك على الأقل قبل إنشاء الرسم.');
    next.shots = chartShots(next,charts);
  } else if (p.shots) next.shots = fitDuration(p.shots,duration);
  else if (!(title || aspect || duration !== p.duration || instruction.match(durationPattern))) {
    throw Error('اذكر العنوان أو المدة. أضف في السطور التالية أرقامًا أو نص كل مشهد.');
  }
  const parsed = projectSchema.safeParse({ ...next, title: next.title || '—', source: next.source || '—' });
  if (!parsed.success) throw Error('راجع طول العنوان والمصدر وبيانات المشاهد.');
  return { ...parsed.data, title: next.title, source: next.source };
}
export const cuts = [0, 4 / 15, 11 / 15, 1];
export const sceneAt = (t: number) => t < cuts[1] ? 0 : t < cuts[2] ? 1 : 2;

export const sizes = { '16:9': [1280,720], '9:16': [720,1280], '1:1': [1080,1080], '4:5': [864,1080] } as const;
export function timeline(p: Project) {
  const intro = Math.round(p.duration * cuts[1]);
  const list: Shot[] = p.shots ?? [
    { kind: 'intro', heading: '', text: p.intro, seconds: intro },
    { kind: 'bars', heading: '', text: '', seconds: p.duration - intro * 2 },
    { kind: 'result', heading: '', text: p.outro, seconds: intro },
  ];
  let end = 0;
  return list.map(shot => {
    const start = end;
    end += shot.seconds;
    return { shot, start, end };
  });
}
export function captionFor(p: Project, s: Shot) {
  if (s.caption?.trim()) return s.caption;
  if (s.kind === 'map') return [s.heading || p.title,...(s.markers || []).map(m => m.label)].join(' · ');
  if (s.kind === 'result') return summary(p.rows);
  if (['rank','bars','trend'].includes(s.kind)) return p.rows.map(r => r.name + ' ' + r.value).join('، ');
  return [s.heading || p.title, s.text].filter(Boolean).join(' — ');
}
export function subtitles(p: Project) {
  const stamp = (t: number) => new Date(t * 1000).toISOString().slice(11,23).replace('.', ',');
  return timeline(p).map(({ shot, start, end }, i) => [
    i + 1, stamp(start) + ' --> ' + stamp(end), captionFor(p, shot).replace(/[<>]/g, '').replace(/\s+/g, ' '), '',
  ].join('\n')).join('\n');
}
export function planFromText(text: string, kind: 'event' | 'quote' | 'end'): Shot[] {
  const lines = splitSlideLines(text);
  return lines.map((line, i) => {
    const parts = line.split('|').map(part => part.trim());
    if (parts.length >= 3) {
      const [label, heading, copy, weight] = parts;
      const aliases: Record<string,Shot['kind']> = { اعمدة: 'bars', محطة: 'event', حدث: 'event', خاتمة: 'end', رقم: 'figure' };
      const normalize = (s:string) => plain(s).replace(/^ال/,'');
      const name = normalize(label);
      const chosen = (Object.keys(sceneKinds) as Shot['kind'][]).find(key => name === key || normalize(sceneKinds[key]) === name)
        ?? (Object.hasOwn(aliases,name) ? aliases[name] : undefined);
      if (!chosen || parts.length > 4) throw Error('راجع نوع المشهد وترتيب الحقول في السطر ' + (i+1) + '.');
      if (chosen === 'map') throw Error('اختر نوع خريطة في محرّر المشهد وأرفق صورة مرخّصة.');
      if (chosen === 'photo') throw Error('أضف الصورة محليًا من محرّر المشاهد.');
      const seconds = weight ? Number(digits(weight)) : Math.min(7, Math.max(3, Math.ceil(copy.length / 16)));
      if ((weight && !/^\d+$/.test(digits(weight))) || !Number.isInteger(seconds) || seconds < 1 || seconds > 90) {
        throw Error('استخدم ثواني كاملة من ١ إلى ٩٠ لكل مشهد.');
      }
      if (heading.length > 96) throw Error('اختصر عنوان المشهد إلى ٩٦ حرفًا.');
      if (['bars','rank','trend'].includes(chosen)) {
        if (copy) throw Error('اترك حقل نص الرسم فارغًا. تُقرأ الأرقام من جدول البيانات فقط.');
      } else if (chosen !== 'intro' && chosen !== 'result' && !copy) throw Error('أكمل النص في السطر ' + (i+1) + '.');
      return { kind: chosen, heading, text: copy, seconds };
    }
    const split = line.indexOf('|');
    if (split > 96) throw Error('اختصر عنوان المشهد إلى ٩٦ حرفًا.');
    return { kind, heading: split > 0 ? line.slice(0, split).trim() : kind === 'event' ? 'المحطة ' + (i + 1) : '',
      text: split > 0 ? line.slice(split + 1).trim() : line, seconds: Math.min(7, Math.max(3, Math.ceil(line.length / 16))) };
  });
}
