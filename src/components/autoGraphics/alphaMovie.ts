// QuickTime PNG, one independent RGBA sample per frame. Keep the PNG blobs
// unchanged and append the index so the browser need not join all video bytes.
const word = (n:number) => [n >>> 8 & 255,n & 255];
const long = (n:number) => [...word(n >>> 16),...word(n)];
const ascii = (s:string) => Array.from(s,c => c.charCodeAt(0));
const empty = (n:number):number[] => Array(n).fill(0);
const atom = (name:string,...parts:number[][]) => {
  const data = parts.flat();
  return [...long(8 + data.length),...ascii(name),...data];
};
const full = (name:string,...parts:number[][]) => atom(name,long(0),...parts);
const transform = [65536,0,0,0,65536,0,0,0,1073741824].flatMap(long);
export const movieFps = 25;
export const maxFrameBytes = 128 * 1024 * 1024;

export function alphaMovie(width:number,height:number,frames:Blob[]) {
  if (![width,height].every(n => Number.isInteger(n) && n > 0 && n <= 4096) ||
      !frames.length || frames.length > movieFps*90 || frames.some(f => f.type !== 'image/png' || !f.size)) throw Error('راجع إطارات الفيديو.');
  const bytes = frames.reduce((sum,frame) => sum + frame.size,0);
  if (bytes > maxFrameBytes) throw Error('تجاوزت الإطارات ١٢٨ ميغابايت. صدّر مشاهد أقصر.');
  const file = atom('ftyp',ascii('qt  '),long(0),ascii('qt  '));
  const duration = long(frames.length);
  const times = [...empty(8),...long(movieFps),...duration];
  const movie = full('mvhd',times,long(65536),word(256),empty(10),transform,empty(24),long(2));
  const track = atom('tkhd',long(7),empty(8),long(1),long(0),duration,empty(16),transform,long(width*65536),long(height*65536));
  const media = full('mdhd',times,word(0),word(0));
  const handler = full('hdlr',ascii('mhlr'),ascii('vide'),empty(12),[5,...ascii('Video')]);
  const info = atom('vmhd',long(1),empty(8));
  const reference = atom('dinf',full('dref',long(1),atom('url ',long(1))));
  const sample = atom('png ',empty(6),word(1),empty(16),word(width),word(height),long(72<<16),long(72<<16),
    long(0),word(1),[3,...ascii('PNG'),...empty(28)],word(32),word(65535));
  const table = atom('stbl',full('stsd',long(1),sample),full('stts',long(1),duration,long(1)),
    full('stsc',long(1),long(1),duration,long(1)),full('stsz',long(0),duration,frames.flatMap(f => long(f.size))),
    full('stco',long(1),long(file.length+8)));
  const moov = atom('moov',movie,atom('trak',track,atom('mdia',media,handler,atom('minf',info,reference,table))));
  return new Blob([new Uint8Array([...file,...long(bytes+8),...ascii('mdat')]),...frames,new Uint8Array(moov)],{type:'video/quicktime'});
}
