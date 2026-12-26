import {parseOgrafTemplateDocument,type OgrafTemplateDocument as Doc,type OgrafTemplateLayer as Layer} from '../../shared/ografTemplateDocument';

export type MaterialTarget = Extract<Layer,{kind:'shape'|'text'}>;
export function canTexture(layer?:Layer):layer is MaterialTarget {
  return !!layer && !layer.locked && (layer.kind === 'shape' ||
    (layer.kind === 'text' && !layer.field && !layer.textMode && !!layer.value.trim()));
}

function pose(l:Layer) {
  const {x,y,width,height,startMs,endMs,entrance,entranceMs,exit,exitMs,easing,opacity,group,frames,rotation,scale} = l;
  return {x,y,width,height,startMs,endMs,entrance,entranceMs,exit,exitMs,easing,opacity,group,frames,rotation,scale};
}
const textureId = (layer:Layer) => 'tex-'+layer.id.slice(-60);
export function textureSource(doc:Doc,texture:Layer) {
  if (texture.kind !== 'logo' || texture.locked) return;
  return doc.layers.find(l => canTexture(l) && textureId(l) === texture.id && l.opacity === 0 &&
    !l.frames?.some(f => f.opacity !== 0));
}
export function withTexture(doc:Doc,id:string,png:string,clipMs?:number) {
  const at = doc.layers.findIndex(l => l.id === id);
  const original = doc.layers[at];
  if (!canTexture(original) || doc.layers.length >= 48) throw Error('اختر مستطيلًا أو نصًا ثابتًا واترك موضعًا للطبقة الجديدة.');
  const next = textureId(original);
  if (doc.layers.some(l => l.id === next || (l !== original && textureId(l) === next))) {
    throw Error('توجد خامة مرتبطة بهذا العنصر. استعد الأصل أولًا أو استخدم نسخة مستقلة.');
  }
  // Visibility in the editor is preview-only. Zero opacity on every pose
  // suppresses the source after a save and avoids doubled antialiased edges.
  const source = {...original,opacity:0,frames:original.frames?.map(frame => ({...frame,opacity:0}))};
  const texture:Layer = {...pose(original),id:next,kind:'logo',png,clipMs};
  const layers = [...doc.layers];
  layers.splice(at,1,source,texture);
  return {doc:parseOgrafTemplateDocument({...doc,layers}),selected:next};
}

export function withoutTexture(doc:Doc,id:string) {
  const texture = doc.layers.find(l => l.id === id);
  const source = texture && textureSource(doc,texture);
  if (!source || !texture) throw Error('تعذّر تحديد الأصل القابل للاستعادة.');
  const layers = doc.layers.filter(l => l !== source).map(l => l === texture ? {...source,...pose(texture)} : l);
  return {doc:parseOgrafTemplateDocument({...doc,layers}),selected:source.id};
}

export function pixelHex(bytes:Uint8ClampedArray) {
  if (bytes[3] < 16) return;
  return '#'+Array.from(bytes.slice(0,3),n => n.toString(16).padStart(2,'0')).join('');
}
export function palette(bytes:Uint8ClampedArray) {
  const bins = new Map<number,{n:number;r:number;g:number;b:number}>();
  for (let i=0;i+3<bytes.length;i+=4) {
    if (bytes[i+3]<128) continue;
    const r=bytes[i],g=bytes[i+1],b=bytes[i+2];
    const key = (r>>5)*64+(g>>5)*8+(b>>5);
    const sum = bins.get(key) ?? {n:0,r:0,g:0,b:0};
    sum.n++; sum.r+=r; sum.g+=g; sum.b+=b;
    bins.set(key,sum);
  }
  const chosen:Uint8ClampedArray[] = [];
  for (const bin of [...bins.values()].sort((a,b)=>b.n-a.n)) {
    const p = new Uint8ClampedArray([bin.r/bin.n,bin.g/bin.n,bin.b/bin.n,255]);
    if (!chosen.some(c => Math.hypot(c[0]-p[0],c[1]-p[1],c[2]-p[2]) < 44)) chosen.push(p);
    if (chosen.length === 6) break;
  }
  return chosen.map(c => pixelHex(c)!);
}

export function cropBox(source:{width:number;height:number},target:{width:number;height:number},x:number,y:number,zoom:number) {
  const scale = Math.max(target.width/source.width,target.height/source.height)*zoom;
  const w = target.width/scale, h = target.height/scale;
  return [Math.max(0,Math.min(source.width-w,x*source.width-w/2)),Math.max(0,Math.min(source.height-h,y*source.height-h/2)),w,h] as const;
}

export function paintMaterial(canvas:HTMLCanvasElement,source:HTMLCanvasElement | HTMLVideoElement,
  target:MaterialTarget | undefined,x:number,y:number,zoom:number) {
    const size = 'videoWidth' in source ? {width:source.videoWidth,height:source.videoHeight} : source;
    const {width,height} = target ?? size;
    const crop = cropBox(size,{width,height},x,y,zoom);
    const ctx = canvas.getContext('2d')!;
    ctx.save();
    ctx.clearRect(0,0,canvas.width,canvas.height);
    ctx.imageSmoothingQuality='high';
    ctx.scale(canvas.width/width,canvas.height/height);
    ctx.drawImage(source,...crop,0,0,width,height);
    if (target?.kind === 'text') {
      const font = (size:number) => size+'px "Segoe UI", sans-serif';
      ctx.font=font(target.fontSize);
      if (target.autoFit) {
        const size = target.fontSize;
        const fit = Math.min(1,height/(size*1.35),width/Math.max(1,ctx.measureText(target.value).width+size*.34));
        ctx.font = font(Math.max(1,Math.floor(size*fit)));
      }
      ctx.direction = target.direction;
      ctx.textAlign = target.alignment;
      ctx.textBaseline = 'middle';
      ctx.globalCompositeOperation = 'destination-in';
      ctx.fillText(target.value,target.alignment === 'right' ? width : target.alignment === 'left' ? 0 : width/2,height/2);
    }
    ctx.restore();
}

export function materialPng(source:HTMLCanvasElement,target:MaterialTarget | undefined,x:number,y:number,zoom:number) {
  const {width,height} = target ?? source;
  if (![width,height].every(value => Number.isInteger(value) && value>0 && value<=4096)) throw Error('راجع أبعاد الطبقة.');
  const canvas = document.createElement('canvas');
  for (const edge of [1024,850,700,560,448,350,288,220]) {
    const scale = Math.min(1,edge/Math.max(width,height));
    canvas.width = Math.max(1,Math.round(width*scale));
    canvas.height = Math.max(1,Math.round(height*scale));
    paintMaterial(canvas,source,target,x,y,zoom);
    const png = canvas.toDataURL('image/png').split(',')[1];
    if (png && atob(png).length <= 262144) {
      const pixels = canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height).data;
      if (!pixels.some((n,i)=>i%4===3 && n>0)) throw Error('منطقة القص شفافة بالكامل. اختر موضعًا آخر.');
      return {png,width:canvas.width,height:canvas.height};
    }
  }
  throw Error('حجم الخامة كبير. قرّب الصورة أو اختر منطقة أخرى.');
}
