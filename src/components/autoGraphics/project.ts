import { z } from 'zod';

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
  intro: 'الافتتاح', bars: 'المقارنة', rank: 'الترتيب', trend: 'الاتجاه',
  figure: 'رقم بارز', quote: 'اقتباس', event: 'محطة زمنية', result: 'النتيجة', end: 'ختام',
};
export const shotSchema = z.object({
  kind: z.enum(['intro', 'bars', 'rank', 'trend', 'figure', 'quote', 'event', 'result', 'end']),
  heading: z.string().max(96), text: z.string().max(300),
  seconds: z.number().int().min(1).max(90), caption: z.string().max(150).optional(),
});
export type Shot = z.infer<typeof shotSchema>;
export const projectSchema = z.object({
  shots: z.array(shotSchema).min(1).max(24).optional(),
  storyboard: z.object({ text: z.string().max(6000), source: z.string().max(94), kind: z.enum(['quote','event','end']) }).optional(),
  aspect: z.enum(['16:9','9:16','1:1','4:5']).optional(),
  captions: z.boolean().optional(),
  voiceLevel: z.number().min(0).max(100).optional(),
  fade: z.boolean().optional(),
  version: z.literal(1), title: z.string().trim().min(1).max(72), source: z.string().trim().min(1).max(94),
  prompt: z.string().max(1000), duration: z.number().int().min(6).max(90), rows: z.array(point).min(2).max(6),
  style: z.enum(['sea', 'plum', 'blue']), script: z.string().max(1500), volume: z.number().min(0).max(100),
  duck: z.boolean(), sample: z.boolean(), intro: z.string().max(60), outro: z.string().max(60),
}).refine(p => !p.shots || Math.abs(p.shots.reduce((n, s) => n + s.seconds, 0) - p.duration) < 0.001);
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
  if (/\.xlsx$/i.test(file.name)) {
    const { readBulletinWorkbook } = await import('../../services/bulletinWorkbook');
    const sheet = await (await readBulletinWorkbook(file)).readSheet(0);
    if (sheet.some(r => Object.keys(r.cells).some(k => k !== 'A' && k !== 'B'))) throw Error('استخدم العمودين A وB فقط.');
    return table(sheet.map(r => [String(r.cells.A ?? ''), String(r.cells.B ?? '')]));
  }
  return table((await file.text()).trim().split(/\r?\n/).map(line => line.split(/[;\t,،]/)));
}

// Deterministic local instructions. Never infer missing source numbers.
export function fromBrief(p: Project): Project {
  const lines = p.prompt.trim().split(/\r?\n/);
  const duration = digits(lines[0]).match(/(\d+)\s*(?:ثوان|ثانية|ثواني|s\b)/i);
  const title = lines[0].match(/«([^»]+)»|"([^"]+)"/);
  const values = lines.slice(1).filter(l => l.trim());
  if (duration && p.shots && Number(duration[1]) !== p.duration) throw Error('عدّل مدة كل مشهد من «تحرير المشاهد» لتغيير المدة الإجمالية.');
  const result = projectSchema.safeParse({ ...p, duration: duration ? Number(duration[1]) : p.duration,
    title: title ? title[1] || title[2] : p.title,
    ...(values.length ? { rows: table(values.map(l => l.split(/[:=]/))), sample: false } : {}) });
  if (!result.success) throw Error('راجع العنوان والمصدر والقيم. المدة من ٦ إلى ٩٠ ثانية.');
  return result.data;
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
  const lines = text.trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length || lines.length > 12 || lines.some(l => l.length > 300))
    throw Error('أدخل حتى ١٢ سطرًا لا يتجاوز كل منها ٣٠٠ حرف. اختصر الفقرات الطويلة أولًا.');
  return lines.map((line, i) => {
    const split = line.indexOf('|');
    if (split > 96) throw Error('اختصر عنوان المشهد إلى ٩٦ حرفًا.');
    return { kind, heading: split > 0 ? line.slice(0, split).trim() : kind === 'event' ? 'المحطة ' + (i + 1) : '',
      text: split > 0 ? line.slice(split + 1).trim() : line, seconds: Math.min(7, Math.max(3, Math.ceil(line.length / 16))) };
  });
}
