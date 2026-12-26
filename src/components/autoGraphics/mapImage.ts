import { z } from 'zod';

const base = z.object({
  jpeg:z.string().max(90000).regex(/^\/9j\/[A-Za-z0-9+/]+={0,2}$/),
  credit:z.string().trim().min(1).max(72),
}).strict();
export type MapImage = z.infer<typeof base>;
// Retain object identity across schema checks. Decoded pixels never enter project JSON.
export const mapImageSchema = z.custom<MapImage>(value => base.safeParse(value).success);
const cache = new WeakMap<MapImage,HTMLCanvasElement>();
export const mapCanvas = (image:MapImage) => cache.get(image);

function dimensions(bytes:Uint8Array) {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) {
    return [view.getUint32(16),view.getUint32(20)];
  }
  if (view.getUint16(0) === 0xffd8) {
    for (let i=2; i+9<bytes.length && bytes[i] === 255;) {
      if ([192,193,194].includes(bytes[i+1])) return [view.getUint16(i+7),view.getUint16(i+5)];
      const n = view.getUint16(i+2);
      if (n < 2) break;
      i += 2+n;
    }
  }
  throw Error();
}

export async function pixels(bytes:Uint8Array<ArrayBuffer>, restoring:boolean, edge=1024) {
  const [width,height] = dimensions(bytes);
  if (!width || !height || width * height > 16_000_000 || Math.max(width,height) > (restoring ? edge : 8192)) throw Error();
  const bitmap = await createImageBitmap(new Blob([bytes],{type:bytes[0] === 255 ? 'image/jpeg' : 'image/png'}));
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1,edge/Math.max(bitmap.width,bitmap.height));
    canvas.width = Math.max(1,Math.round(bitmap.width*scale));
    canvas.height = Math.max(1,Math.round(bitmap.height*scale));
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#102637';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(bitmap,0,0,canvas.width,canvas.height);
    return canvas;
  } finally { bitmap.close(); }
}

export async function restoreMap(map?:MapImage) {
  if (!map || cache.has(map)) return;
  const bytes = Uint8Array.from(atob(map.jpeg),c => c.charCodeAt(0));
  cache.set(map,await pixels(bytes,true));
}

export async function prepareMap(file:File, credit:string):Promise<MapImage> {
  if (!file.size || file.size > 6_000_000 || !credit.trim()) throw Error();
  const canvas = await pixels(new Uint8Array(await file.arrayBuffer()),false);
  for (const quality of [0.87,0.72,0.55,0.4]) {
    const jpeg = canvas.toDataURL('image/jpeg',quality).split(',')[1];
    if (jpeg.length > 90000) continue;
    const image = base.parse({jpeg,credit});
    await restoreMap(image);
    return image;
  }
  throw Error();
}
