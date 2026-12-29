// Consume only Madar Graphics' one-session BrowserOutput. Never execute the page,
// reuse cookies, follow redirects or pass the capability URL into the player.
import { get } from 'node:http';
import { randomUUID } from 'node:crypto';
import { crc32 } from 'node:zlib';

// Accept only complete, non-interlaced 1080p RGBA frames from the controller.
function validFrame(buf) {
  if (buf.length < 58 || buf.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
    buf.readUInt32BE(16) !== 1920 || buf.readUInt32BE(20) !== 1080 || buf[24] !== 8 ||
    buf[25] !== 6 || buf[26] || buf[27] || buf[28]) return false;
  let hasPixels = false;
  for (let p = 8, count = 0; p + 12 <= buf.length && ++count <= 4096;) {
    const length = buf.readUInt32BE(p);
    const next = p + 12 + length;
    if (next > buf.length || crc32(buf.subarray(p + 4, next - 4)) !== buf.readUInt32BE(next - 4)) return false;
    const name = buf.toString('latin1', p + 4, p + 8);
    if (name === 'IHDR' && p !== 8) return false;
    if (name === 'IDAT' && length) hasPixels = true;
    if (name === 'IEND') return hasPixels && !length && next === buf.length;
    p = next;
  }
  return false;
}

function read(address,source,signal){
  return new Promise((resolve,reject)=>{
    const limit=source?10*1024*1024:8192;
    const fail=()=>reject(new Error('Graphics channel unavailable'));
    const req=get(address+(source?'frame.png':''),{signal,agent:false,headers:{'Accept-Encoding':'identity'}},res=>{
      const size=Number(res.headers['content-length']);
      if(res.statusCode!==200||res.headers['content-type']!==(source?'image/png':'text/html')||
        !Number.isSafeInteger(size)||size<=0||size>limit||res.headers['content-encoding']||
        (source&&res.headers['x-madar-source']!==source)){
        res.destroy();fail();return;
      }
      const parts=[];
      let bytes=0;
      res.on('error',fail);
      res.on('data',chunk=>{bytes+=chunk.length;if(bytes>size){res.destroy();fail();}else parts.push(chunk);});
      res.on('end',()=>{
        if(!res.complete||bytes!==size)return fail();
        const buf=Buffer.concat(parts);
        if(!source){
          const tag=/<canvas width=1920 height=1080 data-source='([a-f0-9]{32})'>/.exec(buf.toString('utf8'));
          if(!tag)return fail();
          return resolve(tag[1]);
        }
        if(!validFrame(buf))return fail();
        resolve(buf);
      });
    });
    req.on('error',fail);
  });
}

export function createGraphicsLink(send){
  let current;
  function stop(){
    if(!current)return;
    current.ctrl.abort();
    clearTimeout(current.timer);
    current=undefined;
    send({type:'graphicsFrame',session:null});
  }
  async function connect(address){
    if(typeof address!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/[a-f0-9]{32}\/$/.test(address)||
       Number(address.split(':')[2].split('/')[0])>65535||address.endsWith('\n')||address.endsWith('\r'))return false;
    stop();
    const link=current={ctrl:new AbortController(),id:randomUUID()};
    const signal=()=>AbortSignal.any([link.ctrl.signal,AbortSignal.timeout(1300)]);
    try{
      const source=await read(address,null,signal());
      async function refresh(){
        try{
          const bytes=await read(address,source,signal());
          if(current!==link)return false;
          const same=bytes.equals(link.last??Buffer.alloc(0));
          if(!send({type:'graphicsFrame',session:link.id,bytes:same?null:bytes}))throw Error();
          link.last=bytes;
          link.timer=setTimeout(refresh,85);
          return true;
        }catch{
          if(current===link)stop();
          return false;
        }
      }
      return await refresh();
    }catch{if(current===link)stop();return false;}
  }
  return {connect,stop};
}
