import { amount, captionFor, formatNumber, sceneKinds, summary, timeline, type Project } from './project';
import { mapCanvas } from './mapImage';
import { photoCanvas, photoWindow } from './photo';
import { drawSlideStyle } from './slideStyle';
import { drawTextScene } from './textScene';
import { fontStacks, videoPalette } from './appearance';

export function drawFrame(canvas: HTMLCanvasElement, p: Project, time: number, transparent = false) {
  const ctx = canvas.getContext('2d')!;
  const { base, wash, accent, secondary } = videoPalette(p);
  const fontFamily = fontStacks[p.typeface ?? 'classic'];
  const list = timeline(p);
  const current = list.find(item => time < item.end) ?? list[list.length - 1];
  const { shot, start } = current;
  const title = shot.heading || p.title;
  const elapsed = time - start;
  const scene = shot.kind;
  const width = canvas.width;
  const height = canvas.height;
  ctx.save();
  const scale = width / 1280;
  const h = height / scale;
  const portrait = h > 1000;
  ctx.scale(scale, scale);
  const ease = (offset = 0) => p.motion === 'still' ? 1 : 1 - Math.pow(1 - Math.min(1,
    Math.max(0, (elapsed - offset) / Math.min(shot.seconds - 0.4, p.motion === 'gentle' ? 1.4 : 0.65))), 3);
  const bg = ctx.createRadialGradient(30, 760, 1, 30, 760, 920);
  bg.addColorStop(0, wash);
  bg.addColorStop(1, base);
  ctx.fillStyle = bg;
  if (transparent) ctx.clearRect(0, 0, 1280, h);
  else ctx.fillRect(0, 0, 1280, h);
  ctx.direction = 'rtl';
  function text(s: string, x: number, y: number, size: number, width: number, color = '#fff', weight = 700, align: CanvasTextAlign = 'right') {
    ctx.textAlign = align;
    ctx.font = weight + ' ' + size + 'px ' + fontFamily;
    ctx.fillStyle = color;
    ctx.fillText(s, x, y, width);
  }
  function paragraph(s: string, y: number, size: number, maxLines: number, color = '#fff') {
    ctx.font = '700 ' + size + 'px ' + fontFamily;
    const lines: string[] = [];
    for (const word of s.trim().split(/\s+/)) {
      const i = lines.length - 1;
      if (i < 0 || (ctx.measureText(lines[i] + ' ' + word).width > 1050 && lines.length < maxLines)) lines.push(word);
      else lines[i] += ' ' + word;
    }
    lines.forEach((line,i) => text(line,640,y + (i - (lines.length - 1) / 2) * size * 1.42,size,1080,color,700,'center'));
  }
  if (scene === 'photo' && shot.photo) {
    const { photo } = shot;
    const image = photoCanvas(photo.image);
    if (image) {
      const crop = photoWindow(photo,image.width,image.height,1280/h,elapsed/shot.seconds,p.motion === 'still');
      ctx.drawImage(image,crop.x,crop.y,crop.width,crop.height,0,0,1280,h);
    }
    const y = h*(photo.position === 'top' ? .22 : photo.position === 'middle' ? .46 : p.captions ? .59 : .69);
    const band = portrait ? 260 : 170;
    const gradient = ctx.createLinearGradient(0,y-band,0,y+band);
    for (const [t,alpha] of [[0,'00'],[.32,'bb'],[.65,'dd'],[1,'00']] as const) gradient.addColorStop(t,base+alpha);
    ctx.fillStyle = gradient;
    ctx.fillRect(0,y-band,1280,band*2);
    const foot = ctx.createLinearGradient(0,h*(p.captions ? .67 : .81),0,h);
    foot.addColorStop(0,base+'00'); foot.addColorStop(.45,base+'de'); foot.addColorStop(1,base);
    ctx.fillStyle = foot;
    ctx.fillRect(0,0,1280,h);
    ctx.globalAlpha = ease();
    ctx.fillStyle = accent;
    ctx.fillRect(1190,y-60,8,112*ease());
    text(title,1154+32*(1-ease()),y+(shot.text ? 0 : 18),portrait ? 79 : 58,1050,'#fff',800);
    ctx.globalAlpha = ease(.17);
    if (shot.text) paragraph(shot.text,y+(portrait ? 86 : 58)+15*(1-ease(.17)),portrait ? 39 : 28,2);
    ctx.globalAlpha = 1;
    if (p.captions) paragraph(captionFor(p,shot),h*.8,portrait ? 37 : 22,2,accent);
    text('صورة • '+photo.image.credit,1190,h*.89,portrait ? 33 : 22,1100,accent);
    text('المصدر • '+p.source+(p.sample ? '  —  بيانات تدريبية' : ''),1190,h*.95,portrait ? 32 : 22,1100,'#fff',500);
    ctx.restore();
    return;
  }
  text('مدار', 1190, h * .12, portrait ? 49 : 27, 500, accent);
  if (scene !== 'text') text(sceneKinds[scene], 90, h * .12, portrait ? 43 : 27, 460, accent, 600, 'left');
  ctx.fillStyle = '#ffffff38';
  ctx.fillRect(90, h * .85, 1100, 2);
  text('المصدر • ' + p.source + (p.sample ? '  —  بيانات تدريبية' : ''), 1190, h * .91, portrait ? 38 : 26, 1100, '#e2ecfa', 500);
  if (p.captions) paragraph(captionFor(p,shot),h * .79,portrait ? 40 : 23,2,accent);
  const index = list.indexOf(current);
  if (p.slideStyle) drawSlideStyle(ctx,p.slideStyle,{ h, accent, secondary, elapsed, seconds:shot.seconds, index, count:list.length, motion:p.motion,
    progressOnly:scene==='text' && p.slideStyle==='news' });
  if (scene === 'text') {
    drawTextScene(ctx,{ title, body:shot.text, h, fontFamily, accent, wash, secondary, index, elapsed,
      seconds:shot.seconds, motion:p.motion, captions:p.captions });
    ctx.restore();
    return;
  }
  ctx.translate(0,(h - 720) / 2 - (p.captions && !portrait ? 40 : 0));
  if (scene === 'map' && p.map) {
    const image = mapCanvas(p.map);
    if (!image) { ctx.restore(); return; }
    const factor = Math.min(1080/image.width,(portrait ? Math.min(1090,h*.49) : 330)/image.height);
    const w = image.width * factor, high = image.height * factor;
    const left = 640-w/2, top = 360-high/2;
    text(title,640,top-22,portrait ? 48 : 35,1080,accent,700,'center');
    ctx.drawImage(image,left,top,w,high);
    text('الخريطة • ' + p.map.credit,640,top+high+28,portrait ? 30 : 22,1080,'#fff',600,'center');
    (shot.markers ?? []).forEach((marker,i) => {
      const t = ease(i*.05);
      if (!t) return;
      const x = left+marker.x*w, y = top+marker.y*high;
      const labelX = Math.max(210,Math.min(1070,x)), labelY = marker.y < .25 ? y + 38 : y - 38;
      ctx.save();
      ctx.globalAlpha = t;
      ctx.fillStyle = '#0d2236ef'; ctx.fillRect(labelX-125,labelY-18,250,36);
      text(marker.label,labelX,labelY+9,24,236,'white',700,'center');
      ctx.fillStyle = accent; ctx.strokeStyle = '#102637'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(x,y,t*11,0,Math.PI*2); ctx.fill(); ctx.stroke();
      ctx.restore();
    });
  } else if (scene === 'intro' && !portrait && (!p.slideStyle || ['infographic','comparison','ranking','report'].includes(p.slideStyle))) {
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = accent + '25';
      const h = (95 + i * 46) * ease(i * 0.08);
      ctx.fillRect(88 + 46 * i, 515 - h, 32, h);
    }
    text(title, 1190, 325 - 22 * ease(), 74, 805, '#fff', 800);
    text(shot.text || (p.shots ? '' : p.rows[0].name + '  /  ' + p.rows[p.rows.length - 1].name), 1190, 410, 38, 790, accent);
  } else if (scene === 'bars' || scene === 'rank') {
    text(title, 1190, portrait ? 125 : 192, portrait ? 70 : 52, 1100, '#fff', 800);
    const max = Math.max(...p.rows.map(row => amount(row.value)), 1);
    const step = 330 / p.rows.length;
    const rows = scene === 'rank' ? [...p.rows].sort((a,b) => amount(b.value) - amount(a.value)) : p.rows;
    rows.forEach((row, i) => {
      const y = 243 + step * (i + 0.5);
      const value = amount(row.value);
      const h = Math.min(56, step * 0.62);
      const w = value / max * 650 * ease(i * 0.07);
      text(row.name, 1190, y + 11, portrait ? 43 : 32, 205);
      text(formatNumber(value), 90, y + 11, 34, 188, '#fff', 800, 'left');
      ctx.fillStyle = '#ffffff18';
      ctx.fillRect(305, y - h / 2, 650, h);
      ctx.fillStyle = i === (scene === 'rank' ? 0 : rows.length - 1) ? accent : secondary;
      ctx.fillRect(955 - w, y - h / 2, w, h);
    });
  } else if (scene === 'trend') {
    text(title, 640, 173, 48, 1060, '#fff', 700, 'center');
    const max = Math.max(...p.rows.map(row => amount(row.value)),1);
    const points = p.rows.map((row,i) => ({x: 1110 - i * 940 / (p.rows.length - 1), y: 464 - amount(row.value) * 203 * ease(i*.05) / max}));
    ctx.lineWidth = 7;
    ctx.strokeStyle = accent;
    ctx.beginPath();
    points.forEach(({ x,y }) => ctx.lineTo(x,y));
    ctx.stroke();
    points.forEach(({x,y},i) => {
      ctx.beginPath(); ctx.arc(x,y,11,0,Math.PI*2); ctx.fillStyle=secondary; ctx.fill();
      text(formatNumber(amount(p.rows[i].value)),x,y-30,30,165,'#fff',700,'center');
      text(p.rows[i].name,x,535,29,172,secondary,700,'center');
    });
  } else if (scene === 'result') {
    text(title, 640, 205, 45, 1050, '#fff', 700, 'center');
    text(summary(p.rows), 640, 396 - 23 * ease(), 96, 1080, accent, 800, 'center');
    text(shot.text || 'من ' + p.rows[0].name + ' إلى ' + p.rows[p.rows.length - 1].name, 640, 490, 34, 1080, '#fff', 600, 'center');
  } else {
    const y = portrait ? 360 - h * .215 : 189;
    text(title,640, y + 20 * (1-ease()),portrait ? 60 : 45,1080,accent,700,'center');
    const copy = scene === 'quote' ? '«' + shot.text + '»' : shot.text;
    if (scene === 'figure') text(copy || p.rows[0].value,640,410,130,1080,'#fff',800,'center');
    else paragraph(copy,397 + 24 * (1-ease()),portrait ? Math.min(60, h / 33) : (copy.length > 155 ? 32 : 44),portrait ? 9 : copy.length > 155 ? 6 : 4);
  }
  ctx.restore();
}
