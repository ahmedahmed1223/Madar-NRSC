// Draw the portable tray and window icon as multi-resolution 32-bit DIBs.
import { writeFile } from 'node:fs/promises';
const sizes = [16,20,24,32,40,48,64,128,256];
const header = Buffer.alloc(6 + sizes.length * 16);
header.writeUInt16LE(1,2);
header.writeUInt16LE(sizes.length,4);
let offset = header.length;
const dibs = sizes.map((n,i) => {
  const stride = Math.ceil(n/32)*4;
  const mask = 40+n*n*4;
  const dib = Buffer.alloc(mask+n*stride);
  dib.writeUInt32LE(40);
  dib.writeUInt32LE(n,4);
  dib.writeUInt32LE(n*2,8);
  dib.writeUInt16LE(1,12);
  dib.writeUInt16LE(32,14);
  dib.writeUInt32LE(n*n*4,20);
  for (let j=0;j<n;j++) for (let i=0;i<n;i++) {
    let r=0,g=0,b=0,count=0;
    for (let v=0;v<4;v++) for (let u=0;u<4;u++) {
      const x=(i+(u+.5)/4)/n, y=1-(j+(v+.5)/4)/n;
      if (Math.hypot(Math.max(0,Math.abs(x-.5)-.27),Math.max(0,Math.abs(y-.5)-.27))>.215) continue;
      const ring = Math.hypot(x-.5,y-.5);
      const white = x>.392 && x<.715 && Math.abs(y-.5)<(.715-x)*.626;
      const aperture = ring>.305 && ring<.377 && !(x>.5 && Math.abs(y-.5)<.092);
      const indicator = Math.hypot(x-.835,y-.5)<.054;
      r += white ? 249 : indicator ? 255 : aperture ? 24 : 10;
      g += white ? 251 : indicator ? 93 : aperture ? 230-73*y : 33+22*(1-y);
      b += white ? 255 : indicator ? 63 : aperture ? 189+42*y : 59+22*x;
      count++;
    }
    const p=40+(j*n+i)*4;
    if (!count) dib[mask+j*stride+(i>>3)] |= 128>>(i%8);
    else {
      dib[p]=Math.round(b/count);
      dib[p+1]=Math.round(g/count);
      dib[p+2]=Math.round(r/count);
      dib[p+3]=Math.round(count*255/16);
    }
  }
  const entry = 6+i*16;
  header[entry] = header[entry+1] = n%256;
  header.writeUInt16LE(1,entry+4);
  header.writeUInt16LE(32,entry+6);
  header.writeUInt32LE(dib.length,entry+8);
  header.writeUInt32LE(offset,entry+12);
  offset+=dib.length;
  return dib;
});
await writeFile(new URL('./playout.ico',import.meta.url),Buffer.concat([header,...dibs]));
