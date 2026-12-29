// Scenes contain references only. Never persist frames, URLs, connection details or PGM ownership.
// Geometry is in a 1920 x 1080 frame. The optical centre of a layer stays fixed on Z moves.
const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));
const num=(n,lo,hi,fallback)=>Number.isFinite(n) ? clamp(n,lo,hi) : fallback;
const color=(s,fallback)=>typeof s==='string' && /^#[a-f\d]{6}$/i.test(s) ? s : fallback;
const nameOf=value=> typeof value==='string' ? value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,60) : '';
export const poseBounds={
  x:[-1920,3840,960], y:[-1080,2160,540], z:[-3000,1000,0],
  w:[32,2880,1920], h:[18,1620,1080],
  rx:[-80,80,0], ry:[-80,80,0], rz:[-180,180,0], opacity:[0,1,1],
};
const poses=Object.keys(poseBounds);
function pose(p,base) {
  const o={};
  for (const k of poses) {
    const [min,max,d]=poseBounds[k];
    o[k]=num(p[k],min,max,base?.[k] ?? d);
  }
  return o;
}
const isObject=p=>p && typeof p==='object' && !Array.isArray(p);
export function validSceneId(id) {
  return typeof id==='string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(id) && !Object.hasOwn(Object.prototype,id);
}

export function normalizeScene(raw) {
  if (!isObject(raw) || (raw.version!==undefined && raw.version!==1) ||
      !Array.isArray(raw.layers) || !raw.layers.length || raw.layers.length>4) return null;
  const layers=[];
  for (const p of raw.layers) {
    if (!isObject(p) || !validSceneId(p.source)) return null;
    const layer={
      source:p.source,...pose(p),
      fit:['contain','stretch'].includes(p.fit)?p.fit:'cover',
      mask:p.mask==='ellipse'?'ellipse':'box',
      border:num(p.border,0,40,0), color:color(p.color,'#ffffff'),
      corner:num(p.corner,0,540,0), shadow:num(p.shadow,0,60,0),
      left:num(p.left,0,95,0), top:num(p.top,0,95,0),
    };
    layer.right=num(p.right,0,95-layer.left,0);
    layer.bottom=num(p.bottom,0,95-layer.top,0);
    for (const key of ['in','out']) {
      if (p[key]==null) continue;
      if (!isObject(p[key])) return null;
      layer[key]=pose(p[key],layer);
    }
    layers.push(layer);
  }
  return { version:1, name:nameOf(raw.name), background:color(raw.background,'#0d1725'),
    durationMs:Math.round(num(raw.durationMs,40,10000,400)/40)*40,
    easing:['linear','easeIn','easeOut'].includes(raw.easing) ? raw.easing : 'smooth',layers };
}

const layouts={
  single:[[960,540,1920,1080]],
  duo:[[496,540,904,824],[1424,540,904,824]],
  trio:[[609,540,1152,1008],[1552,282,688,492],[1552,798,688,492]],
  quad:[[480,270,944,524],[1440,270,944,524],[480,810,944,524],[1440,810,944,524]],
  pip:[[960,540,1920,1080],[1568,855,608,342]],
};
export function makeScene(layout='single',ids=['program']) {
  return normalizeScene({layers:(Object.hasOwn(layouts,layout)?layouts[layout]:layouts.single).map(([x,y,w,h],i)=>({
    x,y,w,h,source:validSceneId(ids[i])?ids[i]:'program',
    ...(layout==='pip' && i===1 ? {shadow:20,border:4} : {}),
  }))});
}
export function sceneSources(scene) {
  return [...new Set(scene?.layers.map(l=>l.source))].filter(validSceneId);
}

export function sceneBank(store) {
  const key='madar.playout.sceneBank.v1';
  const limit=64;
  let entries=[];
  try {
    const raw=store.getItem(key);
    if(raw && raw.length<1024*1024) entries=JSON.parse(raw).slice(0,limit).map(normalizeScene).filter(s=>s?.name);
  } catch { /* A damaged or unavailable local bank does not prevent live work. */ }
  function commit(next) {
    if (next.length>limit) return false;
    try { store.setItem(key,JSON.stringify(next)); }
    catch { return false; }
    entries=next;
    return true;
  }
  return {
    list:()=>entries.map(normalizeScene),
    save(name,scene) {
      const snap=normalizeScene({...scene,name});
      if(!snap?.name) return false;
      return commit([snap,...entries.filter(s=>s.name!==snap.name)]);
    },
    remove:name=>commit(entries.filter(s=>s.name!==name)),
  };
}

export function scenePose(layer,scene,elapsedMs=Infinity,phase='in') {
  if ((phase!=='in' && phase!=='out') || !layer[phase]) return layer;
  const start=phase==='in'?layer.in:layer, end=phase==='in'?layer:layer.out;
  let t=clamp(elapsedMs/scene.durationMs,0,1);
  if(scene.easing==='smooth') t=t*t*(3-2*t);
  else if(scene.easing==='easeIn') t=t*t;
  else if(scene.easing==='easeOut') t=1-(1-t)*(1-t);
  const result={...layer};
  for (const k of poses) result[k]=start[k]+(end[k]-start[k])*t;
  return result;
}

const rad=Math.PI/180, focal=3000;
function projection(o) {
  // Local X, then Y, then Z roll. q is clip-space W, used by WebGL for
  // perspective-correct sampling. Bounds guarantee the near plane can't be crossed.
  const cx=Math.cos(o.rx*rad),sx=Math.sin(o.rx*rad),cy=Math.cos(o.ry*rad),sy=Math.sin(o.ry*rad);
  const cz=Math.cos(o.rz*rad),sz=Math.sin(o.rz*rad);
  return (u,v)=>{
    const x=(u-.5)*o.w,y=(v-.5)*o.h;
    const a=x*cy+y*sx*sy,b=y*cx;
    const q=1-(o.z-x*sy+y*sx*cy)/focal;
    return {x:o.x+(a*cz-b*sz)/q,y:o.y+(a*sz+b*cz)/q,q};
  };
}
export function sceneCorners(o) {
  const p=projection(o);
  return [p(0,0),p(1,0),p(1,1),p(0,1)];
}
export function sourceFrame(o,width,height) {
  if(!(width>0 && height>0))return null;
  let sx=width*o.left/100,sy=height*o.top/100;
  let sw=width*(100-o.left-o.right)/100,sh=height*(100-o.top-o.bottom)/100;
  let dw=o.w,dh=o.h;
  if (o.fit==='contain') {
    const factor=Math.min(dw/sw,dh/sh);
    dw=sw*factor;dh=sh*factor;
  } else if(o.fit==='cover') {
    const factor=Math.max(dw/sw,dh/sh);
    const width=dw/factor,height=dh/factor;
    sx+=(sw-width)/2;sy+=(sh-height)/2;
    sw=width;sh=height;
  }
  return {sx,sy,sw,sh,dx:(o.w-dw)/2,dy:(o.h-dh)/2,dw,dh};
}

// Perspective surfaces use one reusable GPU texture. No context or canvas is created
// for ordinary flat layouts. Release the texture with the renderer on engine shutdown.
function projectiveBlit(surface) {
  const gl=surface.getContext('webgl',{alpha:true,premultipliedAlpha:true,antialias:false,
    depth:false,stencil:false,failIfMajorPerformanceCaveat:true});
  if(!gl) return null;
  const program=gl.createProgram();
  const compile=(kind,code)=>{
    const shader=gl.createShader(kind);
    gl.shaderSource(shader,code);
    gl.compileShader(shader);
    gl.attachShader(program,shader);
    gl.deleteShader(shader);
  };
  compile(gl.VERTEX_SHADER,`attribute vec3 p;
    attribute vec2 uv;
    varying highp vec2 st;
    void main(){ gl_Position=vec4(p.xy*p.z,0.0,p.z); st=uv; }`);
  compile(gl.FRAGMENT_SHADER,`precision highp float;
    uniform sampler2D tex;
    varying highp vec2 st;
    void main(){ gl_FragColor=texture2D(tex,st); }`);
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS)){gl.deleteProgram(program);return null;}
  gl.useProgram(program);
  const buf=gl.createBuffer(),vertices=new Float32Array(20);
  gl.bindBuffer(gl.ARRAY_BUFFER,buf);
  const texture=gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D,texture);
  for(const axis of [gl.TEXTURE_WRAP_T,gl.TEXTURE_WRAP_S]) gl.texParameteri(gl.TEXTURE_2D,axis,gl.CLAMP_TO_EDGE);
  for(const filter of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D,filter,gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
  gl.bufferData(gl.ARRAY_BUFFER,vertices.byteLength,gl.DYNAMIC_DRAW);
  for (const [key,size,offset] of [['p',3,0],['uv',2,12]]) {
    const attr=gl.getAttribLocation(program,key);
    gl.enableVertexAttribArray(attr);
    gl.vertexAttribPointer(attr,size,gl.FLOAT,false,20,offset);
  }
  const maxTexture=gl.getParameter(gl.MAX_TEXTURE_SIZE);
  return {
    draw(ctx,source,width,height,map,frame,o) {
      if(gl.isContextLost() || width>maxTexture || height>maxTexture)return false;
      const dest=ctx.canvas;
      if(surface.width!==dest.width || surface.height!==dest.height){
        surface.width=dest.width;surface.height=dest.height;
        gl.viewport(0,0,dest.width,dest.height);
      }
      const {sx,sy,sw,sh,dx,dy,dw,dh}=frame;
      for(let i=0;i<4;i++){
        const u=i%2,v=i>>1,pt=map((dx+u*dw)/o.w,(dy+v*dh)/o.h);
        vertices[i*5]=pt.x/960-1;vertices[i*5+1]=1-pt.y/540;
        vertices[i*5+2]=pt.q;
        vertices[i*5+3]=(sx+u*sw)/width;vertices[i*5+4]=(sy+v*sh)/height;
      }
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bufferSubData(gl.ARRAY_BUFFER,0,vertices);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,source);
      gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      if(gl.isContextLost()) return false;
      ctx.drawImage(surface,0,0,1920,1080);
      return true;
    },
    dispose(){
      gl.deleteTexture(texture);
      gl.deleteBuffer(buf);
      gl.deleteProgram(program);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  };
}

// No WebGL (including a lost device). Approximate the same projected surface
// with a bounded mesh, using direct affine draws when there is no tilt.
function mesh(ctx,source,map,{sx,sy,sw,sh,dx,dy,dw,dh},o) {
  const density=Math.max(Math.abs(o.rx),Math.abs(o.ry));
  const n=density===0?1:Math.min(8,Math.ceil(2+density/11));
  const w=sw/n,h=sh/n;
  const project=(x,y)=>map((dx+dw*x/n)/o.w,(dy+dh*y/n)/o.h);
  const draw=(a,b,c,x,y,reverse)=>{
    ctx.save();
    try{
      if(n>1){
        // Expand at the shared edges by a screen pixel to avoid antialiased cracks.
        const mx=(a.x+b.x+c.x)/3,my=(a.y+b.y+c.y)/3;
        const spread=1+Math.min(.1,Math.max(1.5/Math.hypot(b.x-a.x,b.y-a.y),1.5/Math.hypot(c.x-a.x,c.y-a.y))*2);
        ctx.beginPath();
        for(const p of [a,b,c])ctx.lineTo(mx+(p.x-mx)*spread,my+(p.y-my)*spread);
        ctx.closePath();ctx.clip();
      }
      const sign=reverse?-1:1;
      ctx.transform((b.x-a.x)*sign/w,(b.y-a.y)*sign/w,(c.x-a.x)*sign/h,(c.y-a.y)*sign/h,a.x,a.y);
      if(n===1)ctx.drawImage(source,sx,sy,sw,sh,0,0,sw,sh);
      else {
        const u=(x+(reverse?1:0))*w,v=(y+(reverse?1:0))*h;
        const x1=Math.max(x*w-3,0),y1=Math.max(y*h-3,0);
        const tw=Math.min((x+1)*w+3,sw)-x1,th=Math.min((y+1)*h+3,sh)-y1;
        ctx.drawImage(source,sx+x1,sy+y1,tw,th,x1-u,y1-v,tw,th);
      }
    }finally{ctx.restore();}
  };
  let row=Array.from({length:n+1},(_,i)=>project(i,0));
  for(let y=0;y<n;y++){
    const next=Array.from({length:n+1},(_,i)=>project(i,y+1));
    for(let x=0;x<n;x++){
      draw(row[x],row[x+1],next[x],x,y,false);
      if(n>1)draw(next[x+1],next[x],row[x+1],x,y,true);
    }
    row=next;
  }
}

function outline(o,map){
  const path=new Path2D();
  const add=(u,v)=>{
    const p=map(u,v);
    path.lineTo(p.x,p.y);
  };
  if(o.mask==='ellipse'){
    for(let i=0;i<80;i++)add(.5+Math.cos(i*Math.PI/40)/2,.5+Math.sin(i*Math.PI/40)/2);
  }else if(o.corner){
    const radius=Math.min(o.w/2,o.h/2,o.corner),rw=radius/o.w,rh=radius/o.h;
    for(let i=0;i<4;i++){
      const x=i===0 || i===3 ?1-rw:rw,y=i<2?1-rh:rh;
      for(let k=0;k<=10;k++){
        const angle=(i+k/10)*Math.PI/2;
        add(x+rw*Math.cos(angle),y+rh*Math.sin(angle));
      }
    }
  }else{
    add(0,0);add(1,0);add(1,1);add(0,1);
  }
  path.closePath();
  return path;
}

export function createSceneRenderer({gpu=true}={}) {
  let blit;
  function paint(ctx,o,source) {
    const w=source?.videoWidth ?? source?.naturalWidth ?? source?.displayWidth ?? source?.width;
    const h=source?.videoHeight ?? source?.naturalHeight ?? source?.displayHeight ?? source?.height;
    const frame=sourceFrame(o,w,h),map=projection(o);
    if(!o.opacity) return !!frame;
    const tilt=!!(o.rx || o.ry);
    ctx.save();
    try {
      ctx.globalAlpha*=o.opacity;
      const path=(tilt || !frame || o.mask==='ellipse'||o.corner||o.border||o.shadow||o.fit==='contain')?outline(o,map):null;
      if (o.shadow) {
        ctx.save();
        ctx.shadowBlur=o.shadow*ctx.canvas.width/1920;
        ctx.shadowOffsetY=o.shadow*.4*ctx.canvas.width/1920;
        ctx.shadowColor='rgba(0,0,0,.72)';
        ctx.fillStyle='#000';
        ctx.fill(path);
        ctx.restore();
      }
      if(path)ctx.clip(path);
      if(!frame || o.fit==='contain'){
        ctx.fillStyle='#000';
        ctx.fill(path);
      }
      if(frame && !tilt && !o.rz && !o.z) {
        const {sx,sy,sw,sh,dx,dy,dw,dh}=frame;
        ctx.drawImage(source,sx,sy,sw,sh,o.x-o.w/2+dx,o.y-o.h/2+dy,dw,dh);
      }else if(frame){
        if(tilt && gpu && blit===undefined) {
          try { blit=projectiveBlit(document.createElement('canvas')); }
          catch { blit=null; }
        }
        if(!tilt || !blit?.draw(ctx,source,w,h,map,frame,o)) mesh(ctx,source,map,frame,o);
      }
      if(o.border) {
        ctx.lineWidth=o.border*2;
        ctx.strokeStyle=o.color;
        ctx.stroke(path);
      }
      return !!frame;
    } finally {ctx.restore();}
  }

  return {
    draw(ctx,scene,resolveSource,elapsedMs=Infinity,phase='in') {
      let ok=true;
      ctx.save();
      try{
        ctx.setTransform(ctx.canvas.width/1920,0,0,ctx.canvas.height/1080,0,0);
        ctx.fillStyle=scene.background;
        ctx.fillRect(0,0,1920,1080);
        for(const layer of scene.layers) {
          const o=scenePose(layer,scene,elapsedMs,phase);
          try { if(!paint(ctx,o,resolveSource(o.source)))ok=false; }
          catch { ok=false; } // A stream can disappear while the output frame is built.
        }
        return ok;
      }finally{ctx.restore();}
    },
    dispose(){blit?.dispose();blit=null;},
  };
}
