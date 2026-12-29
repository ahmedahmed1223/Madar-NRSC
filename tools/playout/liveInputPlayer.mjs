// The hidden output owns decoders. A desk reload only reattaches to the report.
// Inputs do not use playlist slots, local filenames, or a browser network URL.
const liveId=/^live-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const maxPacket=12*1024*1024;
const fail=()=>{throw Error('Live input unavailable')};
const heartbeat=104,webPng=112,webJpg=106,ndiJpg=110,ndiPng=97;
const samples=1920,pcmBytes=samples*8;
const validTags=new Set([heartbeat,webJpg,webPng,ndiJpg,ndiPng]);

// Reads may split or coalesce packet boundaries. Pre-allocate only one validated
// payload, not a growing concatenation of every previous IPC segment.
export function packetReader(consume) {
  const header=new Uint8Array(5);
  let filled=0,packet;
  return async part=>{
    for(let offset=0;offset<part.length;){
      const target=packet||header;
      const size=Math.min(part.length-offset,target.length-filled);
      target.set(part.subarray(offset,offset+size),filled);
      offset+=size;
      filled+=size;
      if(filled<target.length)break;
      filled=0;
      const tag=header[0];
      if(packet){
        const body=packet;
        packet=null;
        await consume(tag,body);
      } else {
        const length=new DataView(header.buffer).getUint32(1,true);
        if(!validTags.has(tag)||length>maxPacket||(!length)!==(tag===heartbeat)||
          ((tag===ndiJpg||tag===ndiPng)&&length<=pcmBytes))fail();
        if(length)packet=new Uint8Array(length);
        else await consume(tag);
      }
    }
  };
}

function awaitEvent(el,event,signal,action){
  return new Promise((resolve,reject)=>{
    const end=e=>{
      el.removeEventListener(event,end);
      el.removeEventListener('error',end);
      signal.removeEventListener('abort',end);
      if(e.type===event)resolve();else reject(Error('media stopped'));
    };
    signal.throwIfAborted();
    el.addEventListener(event,end);
    el.addEventListener('error',end);
    signal.addEventListener('abort',end);
    try{action?.()}catch{end({type:'error'})}
  });
}

// Select the actual tracks emitted by FFmpeg, including silent camera feeds.
export function mp4Init(chunks) {
  const length=chunks.reduce((size,chunk)=>size+chunk.byteLength,0);
  if(length>2*1024*1024)fail();
  const bytes=new Uint8Array(length);
  let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}
  const data=new DataView(bytes.buffer);
  for(let pos=0;pos+8<=bytes.length;){
    const size=data.getUint32(pos);
    if(size<8||size>2*1024*1024)fail();
    if(size+pos>length)break;
    if(data.getUint32(pos+4)===0x6d6f6f76){ // moov
      const init=new TextDecoder('latin1').decode(bytes.subarray(pos,pos+size));
      if(!init.includes('avc1'))fail();
      return {bytes,audio:init.includes('mp4a')};
    }
    pos+=size;
  }
}

async function receiveVideo(player,reader,owner,frame) {
  const {signal}=owner,el=player.el,media=new MediaSource();
  const url=URL.createObjectURL(media);
  let callbackId,playing=false;
  signal.addEventListener('abort',()=>{
    if(callbackId!==undefined)el.cancelVideoFrameCallback(callbackId);
    el.pause();el.removeAttribute('src');el.load();URL.revokeObjectURL(url);
  },{once:true});
  el.addEventListener('error',()=>owner.abort(),{signal});
  await awaitEvent(media,'sourceopen',signal,()=>{el.src=url;el.load()});
  const chunks=[];
  let init;
  while(!init){
    const {done,value}=await reader.read();
    signal.throwIfAborted();
    if(done)fail();
    chunks.push(value);init=mp4Init(chunks);
  }
  const mime='video/mp4; codecs="avc1.42C028'+(init.audio?', mp4a.40.2':'')+'"';
  const buffer=media.addSourceBuffer(mime);
  player.audio=init.audio;
  function progress(){
    if(signal.aborted)return;
    if(el.readyState>=2&&el.videoWidth>0)frame();
    callbackId=el.requestVideoFrameCallback(progress);
  }
  callbackId=el.requestVideoFrameCallback(progress);
  let bytes=init.bytes;
  for(;;){
    await awaitEvent(buffer,'updateend',signal,()=>buffer.appendBuffer(bytes));
    signal.throwIfAborted();
    if(buffer.buffered.length){
      const end=buffer.buffered.end(buffer.buffered.length-1);
      // Keep a short, seekable window instead of appending to an unbounded
      // timeline. If input stalled, rejoin near live rather than replaying it.
      if(playing && !el.seeking && end-el.currentTime>1.25)el.currentTime=Math.max(0,end-.4);
      if(el.currentTime-buffer.buffered.start(0)>7)
        await awaitEvent(buffer,'updateend',signal,()=>buffer.remove(0,el.currentTime-4));
      if(!playing){playing=true;void el.play().catch(()=>owner.abort())}
    }
    const {done,value}=await reader.read();
    signal.throwIfAborted();
    if(done)fail();
    bytes=value;
  }
}

async function receiveFrames(player,reader,owner,frame,beat) {
  const {signal}=owner,canvas=player.el,ctx=canvas.getContext('2d',{alpha:true});
  const audio=player.audioNode?.context;
  const pending=new Map(),sounds=new Set();
  let audioTime=0;
  signal.addEventListener('abort',()=>{
    for(const [timer,picture] of pending){clearTimeout(timer);picture.close()}
    pending.clear();
    for(const node of sounds){node.stop();node.disconnect()}
    sounds.clear();
  },{once:true});
  function present(image){
    if(canvas.width!==image.width||canvas.height!==image.height){canvas.width=image.width;canvas.height=image.height}
    ctx.globalCompositeOperation='copy';
    ctx.drawImage(image,0,0);
    image.close();
    frame();
  }
  const parse=packetReader(async(tag,bytes)=>{
    if(tag===heartbeat){if(player.ready)beat();return}
    const ndi=tag===ndiJpg||tag===ndiPng;
    if(ndi!==(player.type==='ndi'))fail();
    const data=new Blob([ndi?bytes.subarray(pcmBytes):bytes],{type:tag===ndiPng||tag===webPng?'image/png':'image/jpeg'});
    const image=await createImageBitmap(data);
    if(signal.aborted){image.close();return}
    if(!ndi||!audio||audio.state!=='running'){present(image);return}
    player.audio=true;
    // Each native frame carries its own 40 ms of stereo audio. Schedule the
    // picture at the same clock position and never let queued latency grow.
    const now=audio.currentTime;
    if(audioTime<now||audioTime>now+.20)audioTime=now+.055;
    if(pending.size>=5||sounds.size>=8){image.close();fail()}
    const buffer=audio.createBuffer(2,samples,48000);
    buffer.copyToChannel(new Float32Array(bytes.buffer,0,samples),0);
    buffer.copyToChannel(new Float32Array(bytes.buffer,samples*4,samples),1);
    const source=audio.createBufferSource();
    source.buffer=buffer;
    source.connect(player.audioNode);
    source.onended=()=>{sounds.delete(source);source.disconnect()};
    sounds.add(source);
    source.start(audioTime);
    const timer=setTimeout(()=>{pending.delete(timer);present(image)},(audioTime-now)*1000);
    pending.set(timer,image);
    audioTime+=.04;
  });
  for(;;){
    const {done,value}=await reader.read();
    signal.throwIfAborted();
    if(done)fail();
    await parse(value);
  }
}

function receive(config,audio) {
  const {id,name,type}=config,video=type==='srt'||type==='rtmp';
  const el=document.createElement(video?'video':'canvas');
  const audioNode=audio?.createGain();
  let mediaSource,disposed=false,active,retryTimer,failures=0,lastFrame=0,lastThumb=0,thumbnail='';
  if(video){
    el.playsInline=true;
    el.muted=!audio;
    if(audio){
      mediaSource=audio.createMediaElementSource(el);
      mediaSource.connect(audioNode);
    }
  }
  const preview=document.createElement('canvas');
  preview.width=160;preview.height=90;
  const ctx=preview.getContext('2d',{alpha:false});
  const player={id,name,type,el,audioNode,status:'connecting',ready:false,audio:false,
    thumbnail(){
      if(!player.ready)return '';
      const now=performance.now();
      if(lastThumb && now-lastThumb<450)return thumbnail;
      try{
        ctx.drawImage(el,0,0,160,90);
        thumbnail=preview.toDataURL('image/jpeg',.64);
        lastThumb=now;
      }catch{return ''}
      return thumbnail;
    },
    age(){return lastFrame?Math.max(0,Math.round(performance.now()-lastFrame)):null},
    dispose(){
      disposed=true;
      clearTimeout(retryTimer);
      active?.abort();
      mediaSource?.disconnect();
      audioNode?.disconnect();
    },
  };
  async function connect(){
    if(disposed)return;
    const owner=active=new AbortController();
    let reader,lastBeat=performance.now(),firstFrame=0;
    const beat=()=>{lastBeat=performance.now()};
    const frame=()=>{
      beat();
      firstFrame||=lastBeat;
      if(lastBeat-firstFrame>4000)failures=0;
      lastFrame=lastBeat;
      player.status='ready';
      player.ready=true;
    };
    player.status=failures?'reconnecting':'connecting';
    const watchdog=setInterval(()=>{
      const elapsed=performance.now()-lastBeat;
      if(firstFrame && elapsed>1100){player.status='stalled';player.ready=false}
      if(elapsed>(firstFrame?3200:15000))owner.abort();
    },250);
    try{
      const response=await fetch('/live/'+id,{signal:owner.signal,cache:'no-store'});
      if(!response.ok||!response.body)fail();
      reader=response.body.getReader();
      if(video)await receiveVideo(player,reader,owner,frame);
      else await receiveFrames(player,reader,owner,frame,beat);
    } catch { /* Status only. Never reflect a transport exception or URL. */ }
    finally{
      clearInterval(watchdog);
      owner.abort();
      reader?.cancel().catch(()=>{});
      player.ready=false;
      player.audio=false;
      thumbnail='';lastThumb=0;
      if(!disposed){
        player.status='retry';
        retryTimer=setTimeout(connect,Math.min(12000,750*2**Math.min(4,failures++)));
      }
    }
  }
  void connect();
  return player;
}

export function createLivePlayers({audioContext=()=>undefined}={}) {
  const players=new Map();
  return {
    sync(configs){
      if(!Array.isArray(configs))return;
      const next=new Map(configs.slice(0,8).filter(c=>liveId.test(c?.id)&&
        ['srt','rtmp','web','ndi'].includes(c?.type)&&typeof c.name==='string').map(c=>[c.id,c]));
      for(const [id,player] of players)if(!next.has(id)){players.delete(id);player.dispose()}
      for(const [id,c] of next)if(!players.has(id))players.set(id,receive(c,audioContext()));
    },
    get:id=>players.get(id),
    report(){
      return Object.fromEntries([...players].map(([id,p])=>[id,{id,name:p.name,type:p.type,status:p.status,
        audio:p.audio,ageMs:p.age(),ready:p.ready,thumbnail:p.thumbnail()}]));
    },
    stop(){for(const p of players.values())p.dispose();players.clear()},
  };
}
