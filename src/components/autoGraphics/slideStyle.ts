import type { Project } from './project';

export type SlideStyle = 'infographic'|'news'|'chronology'|'quote'|'social'|'program';
export const slideStyles = ['infographic','comparison','ranking','report','news','chronology','quote',
  'cards','bulletin','program','awareness','social','vertical'] as const;
export type SlidePreset = typeof slideStyles[number];
export const slideStyleLabels: Record<SlidePreset,string> = {
  infographic:'إنفوجرافيك إحصائي', comparison:'مقارنة فترتين', ranking:'تصنيف وترتيب', report:'شرح بيانات وتقرير',
  news:'خبر قصير', chronology:'تسلسل زمني', quote:'اقتباسات وتصريحات', cards:'بطاقات معلومات',
  bulletin:'ملخّص نشرة', program:'مقدّمة برنامج', awareness:'فيديو توعوي', social:'منشور اجتماعي', vertical:'فيديو عمودي قصير',
};
export function slideStyleFor(p: Project): SlideStyle {
  switch (p.slideStyle) {
    case 'comparison': case 'ranking': case 'report': case 'cards': return 'infographic';
    case 'bulletin': case 'awareness': return 'news';
    case 'vertical': return 'social';
    default:
      if (p.slideStyle) return p.slideStyle;
      if (p.shots?.some(s => ['bars','trend','rank','result','figure'].includes(s.kind))) return 'infographic';
      if (p.storyboard?.kind === 'quote' || p.shots?.some(s => s.kind === 'quote')) return 'quote';
      if (p.storyboard?.kind === 'event' || p.shots?.some(s => s.kind === 'event')) return 'chronology';
      return p.shots || p.storyboard ? 'news' : 'infographic';
  }
}

// Keep explicit shot instructions intact. Split prose at a sentence, then clause,
// then word boundary. A date/speaker remains attached to every part of its copy.
function splitLine(line:string, target:number, literal:boolean) {
  const separator = literal ? -1 : line.indexOf('|');
  if (separator === 0 || separator > 96 || line.indexOf('|',separator+1) >= 0) {
    if (line.length > 300) throw Error('قسّم المشهد المنسّق إلى أسطر لا يتجاوز كل منها ٣٠٠ حرف.');
    return [line];
  }
  const prefix = line.slice(0,separator+1);
  let copy = line.slice(prefix.length).trim();
  const limit = Math.min(300-prefix.length,target);
  const lines: string[] = [];
  while (copy.length > limit) {
    const head = copy.slice(0,limit+1);
    let end = -1;
    for (const pattern of [/[.؟!…]["»”]?\s/gu, /[,،؛:]\s/gu, /\s/gu]) {
      for (const match of head.matchAll(pattern)) end = match.index + match[0].length - 1;
      if (end >= limit*.45) break;
    }
    if (end < 1) {
      end = copy.search(/\s/u);
      if (end < 0 && copy.length <= 300-prefix.length) break;
      if (end < 1 || end > 300-prefix.length) throw Error('اختصر الكلمة الطويلة أو أضف مسافة بين الكلمات.');
    }
    lines.push(prefix + copy.slice(0,end).trim());
    copy = copy.slice(end).trimStart();
  }
  lines.push(prefix+copy);
  return lines;
}

export function splitSlideLines(text:string,literal=false): string[] {
  if (!text.trim() || text.length > 6000) throw Error('اكتب مادة من حرف واحد إلى ٦٠٠٠ حرف.');
  const lines = text.trim().split(/\r?\n/u).map(l => l.trim()).filter(Boolean);
  // Leave room for the automatic opening shot in the 24-shot project.
  for (const target of [145,205,270,300]) {
    const result = lines.flatMap(line => splitLine(line,target,literal));
    if (result.length <= 23) return result;
  }
  throw Error('قسّم المادة إلى أكثر من فيديو. الحدّ ٢٣ مشهدًا مع مشهد افتتاح إضافي.');
}

type SlideFrame = {
  h:number; accent:string; secondary:string; elapsed:number; seconds:number;
  index:number; count:number; motion?:Project['motion']; progressOnly?:boolean;
};
// x/y travel in 1280-wide design space and starting scale. Only content moves.
const entrance: Record<SlidePreset,[number,number,number]> = {
  infographic:[0,15,.96], comparison:[25,0,.99], ranking:[0,22,.98], report:[-22,0,1],
  news:[27,0,1], chronology:[0,20,1], quote:[0,-11,.95], cards:[-16,12,.96],
  bulletin:[24,-6,.99], program:[0,0,.9], awareness:[0,16,.98], social:[-12,8,.93], vertical:[0,24,.96],
};
const clamp = (t:number) => Math.max(0,Math.min(1,t));
const smooth = (t:number) => t*t*(3-2*t);

/** Paint only in the safe outer gutters and top margin. The caller owns the
 * context save/restore so the final transform affects the slide, not the HUD. */
export function drawSlideStyle(ctx:CanvasRenderingContext2D, style:SlidePreset, frame:SlideFrame) {
  const { h,accent,secondary,seconds,elapsed,index,count,motion } = frame;
  const still = motion === 'still';
  const gentle = motion === 'gentle';
  const fraction = still ? 1 : clamp(elapsed/seconds);
  const enter = still ? 1 : smooth(clamp(elapsed/Math.min(seconds*.36,gentle ? .84 : .48)));
  const leave = still || index === count-1 ? 0 : smooth(clamp(1-(seconds-elapsed)/Math.min(seconds*.18,gentle ? .35 : .23)));
  const intensity = gentle ? .38 : 1;
  const width = (1100-(count-1)*7)/count;
  const pulse = (i:number) => still ? 1 : 1-intensity*.36*(1+Math.cos(Math.PI*(i*.38+fraction*2)));
  ctx.save();
  function box(x:number,y:number,w:number,height:number,color=accent) {
    ctx.fillStyle = color;
    ctx.fillRect(x,y,w,height);
  }
  function dot(x:number,y:number,r:number,color=accent) {
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fill();
  }
  for (let i=0;i<count;i++) {
    const right = 1190-i*(width+7);
    box(right-width,h*.035,width,5,'#ffffff28');
    const filled = width*(i < index ? 1 : i === index ? fraction : 0);
    if (filled) box(right-filled,h*.035,filled,5,i === index ? accent : secondary);
  }
  if(frame.progressOnly) { ctx.restore(); return; }
  const mid = h*.48, top = h*.21, span = h*.54;
  switch (style) {
    case 'infographic':
      for (let i=0;i<12;i++) {
        const value = 9+(i%4)*8*pulse(i);
        box(1253-value,mid+(i-6)*19,value,11,i%4 === 3 ? accent : secondary);
      }
      break;
    case 'comparison':
      box(1220,mid-12-span*.36*enter,13,span*.36*enter);
      box(1220,mid+12,13,span*.36*enter,secondary);
      box(1211,mid-2,31,4,'#ffffff');
      break;
    case 'ranking':
      for (let i=0;i<5;i++) box(1216,mid+(i-2)*38,(38-6*i)*smooth(clamp(enter*2-i*.25)),20,i ? secondary : accent);
      break;
    case 'report':
      box(1225,top,2,span,secondary);
      for (let i=0;i<13;i++) box(1225,top+i*span/12, i%3 ? 10 : 23,3,secondary);
      dot(1226,top+span*(1-fraction),8);
      break;
    case 'news':
      box(1218,top,12,span*enter);
      box(1237,top+span*.6*fraction,5,span*.4,secondary);
      break;
    case 'chronology':
      box(1228,top,3,span,'#ffffff50');
      box(1228,top,3,span*(index+fraction)/count);
      for (let i=0;i<count;i++) dot(1229,top+span*(i+.5)/count,i===index ? 10 : 4,i>index ? secondary : accent);
      break;
    case 'quote':
      for (const x of [33,53,1227,1247]) {
        const right = x>640, y = right ? top : top+span;
        dot(x,y,8);
        box(x-2,y,6,(right ? 1 : -1)*(9+18*enter));
      }
      break;
    case 'cards':
      for (let i=0;i<3;i++) box(1212+i*12,top+14*i,6,(span-i*28)*smooth(clamp(1.5*enter-i*.25)),i ? secondary : accent);
      break;
    case 'bulletin':
      for (let i=0;i<5;i++) {
        box(1212,mid+(i-2)*28,26*pulse(i),5,secondary);
        box(1244,mid+(i-2)*28-1,7,7);
      }
      break;
    case 'program':
      for (const x of [0,1280]) {
        ctx.strokeStyle = accent;
        ctx.lineWidth = 4;
        for (let i=0;i<3;i++) {
          ctx.beginPath(); ctx.arc(x,mid,(26+i*18)*(.88+.12*pulse(i)),0,Math.PI*2); ctx.stroke();
        }
      }
      break;
    case 'awareness':
      for (let i=0;i<3;i++) {
        const y = mid+40*(i-1);
        dot(1230,y,12,i===index%3 ? accent : secondary);
        box(1228,y+12,4,12*enter,i<2 ? secondary : 'transparent');
      }
      break;
    case 'social':
      for (const x of [28,1247]) {
        const align = x<640 ? 1 : -1;
        for (const direction of [-1,1]) {
          const y = mid+direction*span/2;
          box(x,y,align*36,6);
          box(x,y,6,-direction*span*.16*enter);
        }
      }
      break;
    case 'vertical':
      for (let i=0;i<4;i++) {
        const y = top+span*(i+1-fraction*.9)/4;
        box(1217,y,10,10); box(1227,y-10,10,10); box(1237,y,10,10);
      }
      break;
  }
  ctx.restore();
  const [x,y,from] = entrance[style];
  const phase = (1-enter-leave)*intensity;
  const scale = 1-(1-from)*(1-enter+leave)*intensity;
  const direction = (style==='comparison' || style==='cards') && index%2 ? -1 : 1;
  // Leave clearance for 6-row charts with two caption lines on a 720p canvas.
  ctx.translate(640+x*.72*phase*direction,h*.5+y*phase*(h > 1000 ? 1 : .25));
  ctx.scale(scale,scale);
  ctx.translate(-640,-h*.5);
  ctx.globalAlpha *= 1-(1-enter+leave)*intensity*.6;
}
