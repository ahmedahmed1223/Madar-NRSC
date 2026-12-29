// A dedicated, ephemeral offscreen browser for operator-approved graphics. It has
// no preload, media permissions, shared login, arbitrary browsing or network path
// to the station's LAN. The playout shell's global DNS block stays in place.
import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { isIPv4 } from 'node:net';
import { randomUUID } from 'node:crypto';

export function allowedPublicIp(value) {
  if(!isIPv4(value))return false;
  const [a,b,c]=value.split('.').map(Number);
  return !(a===0 || a===10 || a===127 || a>=224 || a===100 && b>=64 && b<=127 ||
    a===169 && b===254 || a===172 && b>=16 && b<=31 ||
    a===192 && (b===168 || b===0 && (c===0 || c===2) || b===88 && c===99) ||
    a===198 && (b===18 || b===19 || b===51 && c===100) || a===203 && b===0 && c===113);
}
const policy="default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "+
  "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'none'; "+
  "worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const denied=()=>new Response(null,{status:403});

// Never forward cookies, credentials, headers or redirects. Pin a public address
// checked once for this session and check the original TLS hostname on every GET.
function retrieve(url,address,signal) {
  return new Promise((resolve,reject)=>{
    const req=get(url,{agent:false,signal,servername:url.hostname,family:4,
      lookup:(_host,_options,cb)=>cb(null,address,4),timeout:7000},res=>{
      const type=res.headers['content-type']?.split(';')[0].trim().toLowerCase()||'';
      if(res.statusCode!==200 || !/^(?:text\/(?:html|plain|css|javascript)|application\/(?:json|javascript)|image\/(?:png|jpeg|gif|webp|svg\+xml|avif)|font\/(?:woff2?|ttf|otf))$/.test(type)){
        res.destroy();resolve(denied());return;
      }
      const chunks=[];
      let bytes=0;
      res.on('error',reject);
      res.on('data',piece=>{
        bytes+=piece.length;
        if(bytes>6*1024*1024)res.destroy(Error('oversize'));
        else chunks.push(piece);
      });
      res.on('end',()=>resolve(new Response(Buffer.concat(chunks),{headers:{
        'Content-Type':res.headers['content-type'],'Cache-Control':'no-store',
        'Content-Security-Policy':policy,'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
      }})));
    });
    req.once('timeout',()=>req.destroy(Error('timeout')));
    req.once('error',reject);
  });
}
export function webInput({BrowserWindow,session,config,wire,done,resolveHost=lookup,retrievePage=retrieve}) {
  const url=new URL(config.url);
  let win,partition,finished=false,pending=0,pulse;
  const lifetime=new AbortController();
  function allowed(raw){
    try{return new URL(raw).origin===url.origin && !new URL(raw).username && !new URL(raw).password}
    catch{return false}
  }
  return new ReadableStream({
    start(controller){
      function stop(){
        if(finished)return;
        finished=true;
        clearInterval(pulse);
        lifetime.abort();
        if(win&&!win.isDestroyed())win.destroy();
        partition?.protocol.unhandle('https');
        if(!wire.cancelled)controller.close();
        done();
      }
      wire.stop=stop;
      async function open(){
        const {address}=await resolveHost(url.hostname,{family:4});
        if(finished)return;
        if(!allowedPublicIp(address))return stop();
        partition=session.fromPartition('graphics-'+randomUUID(),{cache:false});
        partition.setPermissionRequestHandler((_w,_p,callback)=>callback(false));
        partition.setPermissionCheckHandler(()=>false);
        partition.on('will-download',e=>e.preventDefault());
        partition.webRequest.onBeforeRequest(({url:raw,resourceType},callback)=>{
          callback({cancel:!(resourceType==='image' && /^(?:data:image\/|blob:https:\/\/)/.test(raw)) &&
            (!allowed(raw)||!raw.startsWith('https://')||!['mainFrame','stylesheet','script','image','font','xhr','other'].includes(resourceType))});
        });
        partition.protocol.handle('https',async request=>{
          if(finished||!allowed(request.url)||request.method!=='GET'||pending>=10)return denied();
          ++pending;
          try{return await retrievePage(new URL(request.url),address,lifetime.signal)}
          catch{return denied()}
          finally{--pending}
        });
        win=new BrowserWindow({show:false,frame:false,width:1280,height:720,useContentSize:true,
          transparent:config.alpha,backgroundColor:config.alpha?'#00000000':'#000000',
          webPreferences:{session:partition,offscreen:true,sandbox:true,nodeIntegration:false,contextIsolation:true,
            devTools:false,webviewTag:false,navigateOnDragDrop:false,webSecurity:true,
            autoplayPolicy:'document-user-activation-required',backgroundThrottling:false}});
        const web=win.webContents;
        win.on('closed',stop);
        web.setWindowOpenHandler(()=>({action:'deny'}));
        web.setAudioMuted(true);
        web.setFrameRate(config.alpha?12:20);
        for(const event of ['will-navigate','will-frame-navigate','will-attach-webview','will-redirect'])
          web.on(event,e=>e.preventDefault());
        for(const event of ['render-process-gone','unresponsive','did-fail-load'])web.on(event,stop);
        let loaded=false;
        web.on('paint',(_event,_rect,image)=>{
          if(!loaded||finished||controller.desiredSize<=0||image.isEmpty())return;
          const payload=config.alpha?image.toPNG():image.toJPEG(90);
          if(!payload.length||payload.length>12*1024*1024)return stop();
          const header=Buffer.alloc(5);
          header.writeUInt8(config.alpha?112:106);
          header.writeUInt32LE(payload.length,1);
          controller.enqueue(header);
          controller.enqueue(payload);
        });
        await win.loadURL(config.url);
        if(finished)return;
        loaded=true;
        web.invalidate();
        // A static web graphic need not repaint continuously to be healthy.
        pulse=setInterval(()=>{if(!finished&&controller.desiredSize>0)controller.enqueue(Buffer.from([104,0,0,0,0]))},500);
      }
      open().catch(stop);
    },
    cancel(){wire.cancelled=true;wire.stop()},
  },new ByteLengthQueuingStrategy({highWaterMark:768*1024}));
}
