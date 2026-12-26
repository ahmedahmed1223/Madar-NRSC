import { z } from 'zod';
import { pixels } from './mapImage';

const imageSchema = z.object({
  jpeg: z.string().max(320000).regex(/^\/9j\/[A-Za-z0-9+/]+={0,2}$/),
  credit: z.string().trim().min(1).max(72),
}).strict();
type PhotoImage = z.infer<typeof imageSchema>;
const cache = new WeakMap<PhotoImage, HTMLCanvasElement>();
export const photoCanvas = (image: PhotoImage) => cache.get(image);
export const photoSchema = z.object({
  image: z.custom<PhotoImage>(v => cache.has(v as PhotoImage) || imageSchema.safeParse(v).success),
  x: z.number().min(0).max(1), y: z.number().min(0).max(1),
  position: z.enum(['top','middle','bottom']),
  motion: z.enum(['in','out','left','right','still']),
}).strict();
export type Photo = z.infer<typeof photoSchema>;

export async function restorePhoto(image:PhotoImage) {
  if (cache.has(image)) return;
  const bytes = Uint8Array.from(atob(image.jpeg),c => c.charCodeAt(0));
  const canvas = await pixels(bytes,true,1280);
  cache.set(Object.freeze(image),canvas);
}

export async function preparePhoto(file:File,credit:string) {
  if (!file.size || file.size > 8*1024*1024 || !credit.trim()) throw Error();
  const canvas = await pixels(new Uint8Array(await file.arrayBuffer()),false,1280);
  for (const quality of [.9,.8,.67,.52,.38,.26]) {
    const jpeg = canvas.toDataURL('image/jpeg',quality).split(',')[1];
    if (jpeg.length > 320000) continue;
    const image = imageSchema.parse({jpeg,credit});
    await restorePhoto(image);
    return image;
  }
  throw Error();
}

// Source rectangle for a cover crop. Reserve room to pan even at extreme focus settings.
export function photoWindow(photo:Photo,w:number,h:number,aspect:number,progress:number,still=false) {
  const mode = still ? 'still' : photo.motion;
  const t = Math.max(0,Math.min(1,progress));
  const p = t*t*(3-2*t);
  const pan = mode === 'right' || mode === 'left';
  const zoom = 1+.15*(pan ? 1 : mode === 'in' ? p : mode === 'out' ? 1-p : 0);
  const width = Math.min(w,h*aspect)/zoom, height = width/aspect;
  const distance = pan ? width*.13 : 0;
  const x = Math.min(w-width-distance,Math.max(0,photo.x*w-(width+distance)/2));
  const y = Math.min(h-height,Math.max(0,photo.y*h-height/2));
  return { x:Math.max(0,x+distance*(mode === 'left' ? 1-p : p)), y:Math.max(0,y), width, height };
}
