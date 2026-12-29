import {normalizeScene,sceneSources,makeScene,createSceneRenderer} from './mixScene.mjs';
import {createLivePlayers} from './liveInputPlayer.mjs';
import {transition,durations,paintMix,weights} from './mixTransition.mjs';

const sources = scene => scene ? sceneSources(scene) : ['program'];
function surface() {
  const canvas = document.createElement('canvas');
  canvas.width=1920;canvas.height=1080;
  return canvas.getContext('2d',{alpha:false});
}
export function cleanMixCommand(cmd) {
  const {type,revision}=cmd;
  if(!Number.isSafeInteger(revision)||revision<0) return null;
  if(type==='sceneFader'){
    if (!Number.isFinite(cmd.value)||cmd.value<0||cmd.value>1) return null;
    return {type,revision,value:cmd.value};
  }
  if(type!=='sceneTake')return null;
  const scene=cmd.scene===null?null:normalizeScene(cmd.scene);
  const fx=transition(cmd.transition);
  if((!scene&&cmd.scene!==null)||!fx)return null;
  const fallback=cmd.fallback||'';
  if(fallback && fallback!=='program' && !/^live-[a-zA-Z0-9-]{1,90}$/.test(fallback))return null;
  return {type,scene,transition:fx,revision,fallback,manual:cmd.manual===true};
}

// Source decoders and the immutable PGM scene live in the output process.
// Only low-rate thumbnails and scene metadata leave this process.
export function createMixer({sound,context,desk,hold,resume,available,notice}) {
  const renderer=createSceneRenderer();
  const players=createLivePlayers({audioContext:context});
  const attached=new Map();
  let configs=[], active=null, move, revision=0, start=0, fallback='', lost=false, linked=false;
  let program, front, back, saved, small, lastThumb=0, thumbnail='', attachedAudio=false;
  const ready = id => id==='program' ? available() : !!players.get(id)?.ready;
  const usable = scene => sources(scene).every(ready);
  const detached=()=>!!active&&!sources(active).includes('program');
  const protectedIds=()=>[...new Set([...sources(active),...sources(move?.next),fallback,move?.fallback,...(desk()?.liveOn()??[])].filter(id=>id&&id!=='program'))];
  function attach() {
    if (!configs.length && !attached.size) return;
    for (const [id,node] of attached) {
      if (players.get(id)?.audioNode===node) continue;
      desk().detach(id);
      attached.delete(id);
    }
    for (const cfg of configs) {
      const node=players.get(cfg.id)?.audioNode;
      if(node&&!attached.has(cfg.id)){
        desk().attach(cfg.id,node,cfg.name);
        attached.set(cfg.id,node);
        attachedAudio=true;
      }
    }
  }
  const gains=(scene,gain,target={})=>{
    for(const id of sources(scene)) {
      const key=id==='program'?'main':id;
      target[key]=Math.min(1,(target[key]||0)+gain);
    }
    return target;
  };
  function follow(at) {
    if(!desk())return;
    const [a,b]=move?weights(move.fx.audio,move.manual?move.value:move.fx.audioMs?(at-move.at)/move.fx.audioMs:1):[1,0];
    // A shared microphone must not double or dip during a dissolve.
    const values=gains(active,lost?0:a);
    if(move)gains(move.next,b,values);
    desk().scene(values,move?20:0);
    attachedAudio=false;
  }
  function finish(scene,at,alternative,rowOwned=false) {
    move=undefined; active=scene; start=at; linked=rowOwned;
    fallback=alternative || ''; lost=false; revision++;
    if(!active || sources(active).includes('program'))resume();else hold();
    follow(at);
  }
  function command(cmd) {
    if(cmd.type==='liveSources'){
      if(cmd.sources.length)sound();
      configs=cmd.sources;
      players.sync(configs);
      attach();
      if(attachedAudio)follow(performance.now());
      return;
    }
    if(cmd.revision!==revision)return;
    const at=performance.now();
    if (cmd.type==='sceneFader') {
      if(!move?.manual)return;
      move.value=cmd.value;
      if(move.value===0) {move=undefined;revision++;follow(at);}
      else if(move.value===1) finish(move.next,at,move.fallback);
      else follow(at);
      return;
    }
    if(move)return;
    if((cmd.scene && !usable(cmd.scene)) || (cmd.fallback&&!ready(cmd.fallback))){
      notice('المصدر أو البديل غير جاهز. بقي الهواء على حاله.'); return;
    }
    sound();attach();
    const fx=durations(cmd.transition);
    if(!fx.totalMs || (!active&&!available()) || !cmd.scene && !available())finish(cmd.scene,at,cmd.fallback);
    else {
      move={at,next:cmd.scene,fx,manual:cmd.manual,value:0,fallback:cmd.fallback};
      follow(at);
    }
  }
  function draw(ctx,paint,at) {
    if(!active&&!move) {paint(ctx);return;}
    program??=surface();front??=surface();back??=surface();saved??=surface();
    if (available()) paint(program);
    if (move && !usable(move.next)) {
      move=undefined;revision++;follow(at);
      notice('انقطع المصدر أثناء النقلة. أُلغيت النقلة.');
    }
    if(active&&!usable(active)) {
      if(!lost){
        lost=true;
        notice('فقد المازج مصدرًا. راجع البديل وفعّل المشهد يدويًا.');
        follow(at);
      }
      if(fallback&&ready(fallback)){
        const alternative=fallback;
        linked=false;
        finish(alternative==='program'?null:makeScene('single',[alternative]),at,'');
        notice('فقد المازج مصدرًا. انتقل الخرج إلى البديل المحدد.');
      }
      else {
        if(!move){ ctx.drawImage(saved.canvas,0,0);return; }
      }
    }
    // Never silently put a recovered remote guest back on air.
    if(lost && !move){ctx.drawImage(saved.canvas,0,0);return;}
    const resolve=id=>id==='program'?program.canvas:players.get(id)?.el;
    const render=(target,scene,t,phase)=>{
      if(scene)return renderer.draw(target,scene,resolve,t,phase);
      target.drawImage(program.canvas,0,0);return true;
    };
    if(move){
      const age=at-move.at;
      const p=move.manual?move.value:move.fx.videoMs?Math.min(1,age/move.fx.videoMs):1;
      if(!lost)render(front,active,p*(active?.durationMs||0),'out');
      if(!render(back,move.next,p*(move.next?.durationMs||0),'in')){
        move=undefined;revision++;follow(at);ctx.drawImage(saved.canvas,0,0);return;
      }
      paintMix(ctx,move.fx.video,p,()=>ctx.drawImage(lost?saved.canvas:front.canvas,0,0),()=>ctx.drawImage(back.canvas,0,0));
      if(!move.manual && age>=move.fx.totalMs)finish(move.next,at-(move.next?.durationMs||0),move.fallback);
      else if(!move.manual)follow(at);
    } else if(render(front,active,at-start,'in')){
      // Swap the last-good buffers instead of copying another full HD frame.
      const previous=saved;saved=front;front=previous;
      ctx.drawImage(saved.canvas,0,0);
    } else {ctx.drawImage(saved.canvas,0,0);return;}
    if(!lost && move)saved.drawImage(ctx.canvas,0,0);
  }
  function report() {
    attach();
    if(attachedAudio)follow(performance.now());
    if((active||move)&&program && performance.now()-lastThumb>350){
      if(!small){
        const el=document.createElement('canvas');
        el.width=320;el.height=180;small=el.getContext('2d');
      }
      small.drawImage(program.canvas,0,0,320,180);
      thumbnail=small.canvas.toDataURL('image/jpeg',.7);lastThumb=performance.now();
    }
    return {revision,active:active?.name||'',owned:!!active,
      detached:detached(),manualOwner:!!active&&!linked,protectedIds:protectedIds(),lost,
      moving:!!move,manual:!!move?.manual,progress:move?.manual?move.value:undefined,
      program:active||move?thumbnail:'',fallback,sources:configs.length?players.report():{}};
  }
  return {draw,command,report,detached,busy:()=>!!(active||move),switching:()=>!!move,
    manual:()=>!!move||!!active&&!linked,
    canLoad:scene=>!scene || !move && (!active||linked) && sources(scene).every(id=>id==='program'||ready(id)),
    load(scene){
      if (!linked && !scene)return;
      finish(scene || null,performance.now(),'',!!scene);
    },
    stop(){
      move=undefined;active=null;linked=false;revision++;fallback='';lost=false;
      // STOP clears the programme, not the input rack. The operator can
      // prepare the next scene without re-entering endpoint credentials.
      desk()?.stop();
      program=front=back=saved=small=undefined;thumbnail='';
    }};
}
