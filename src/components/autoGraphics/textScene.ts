import type {Project} from './project';

type Frame = Pick<Project,'motion'|'captions'> & {
  title:string; body:string; fontFamily:string; accent:string; secondary:string; wash:string;
  index:number; elapsed:number; seconds:number; h:number;
};

// Measure complete words once at a common size. Fit and balance lines using
// those widths, never by splitting a connected Arabic word into characters.
function fit(ctx:CanvasRenderingContext2D, copy:string, width:number, height:number, maxSize:number) {
  const words=copy.trim().split(/\s+/u);
  const widths=words.map(word=>ctx.measureText(word).width/100);
  const space=ctx.measureText(' ').width/100;
  const wrap=(limit:number)=>{
    const lines:string[]=[];
    let used=0;
    for(const [i,word] of words.entries()){
      if (!i || used+space+widths[i]>limit) {
        lines.push(word);
        used=widths[i];
      } else {
        lines[lines.length-1]+=' '+word;
        used+=space+widths[i];
      }
    }
    return lines;
  };
  let size=1;
  for(let upper=maxSize;size<upper;){
    const mid=Math.ceil((size+upper)/2);
    if (wrap(width/mid).length*mid*1.4>height) upper=mid-1;
    else size=mid;
  }
  let lines=wrap(width/size);
  // For a headline avoid leaving one short word stranded on the last line.
  if (lines.length>1 && lines.length<=4) {
    let min=0,max=width/size;
    for(let i=0;i<6;i++){
      const limit=(min+max)/2, candidate=wrap(limit);
      if(candidate.length>lines.length) min=limit;
      else { max=limit; lines=candidate; }
    }
  }
  const step=size*1.4;
  return {lines,size,step,height:lines.length*step};
}

function compose(ctx:CanvasRenderingContext2D, frame:Frame) {
  const {title,body,h,index,captions}=frame;
  const tall=h>1000;
  const top=h*.175, bottom=h*(captions ? .69 : .79);
  const center=(top+bottom)/2;
  // Emphasise only an explicit leading figure, never a number inferred
  // from context, a date fragment or the placeholder data table.
  const figure=!body.trim() && /^([0-9٠-٩۰-۹]+(?:[.٫٬,][0-9٠-٩۰-۹]+)*[%٪]?)\s+(.+)$/u.exec(title.trim());
  const layout=figure?'figure':(['lead','column','band','focus'] as const)[index%4];
  const heading=figure?figure[1]:title;
  const copy=figure?figure[2]:body.trim();
  const right=layout==='column';
  const width=right?960:1050;
  const maxHeight=bottom-top-(tall?110:48);
  const gap=tall?40:17;
  const sizes = tall ? {figure:238, lead:136, column:124, band:106, focus:115}
    : {figure:155, lead:90, column:87, band:74, focus:83};
  const heightRatio = figure ? .56 : copy ? .32 : 1;
  const headline=fit(ctx,heading,width,maxHeight*heightRatio,copy&&!figure ? (tall?76:49) : sizes[layout]);
  const paragraph=copy?fit(ctx,copy,width,maxHeight-headline.height-gap,tall?97:65):null;
  const height=headline.height+(paragraph?paragraph.height+gap:0);
  const y=center-height/2;
  return {layout,center,width,gap,tall,right,height,y,headline,paragraph};
}

// Keep one layout per canvas, recomputing after edits, resizing or font loading.
const layouts=new WeakMap<CanvasRenderingContext2D,{key:string;data:ReturnType<typeof compose>}>();

export function drawTextScene(ctx:CanvasRenderingContext2D, frame:Frame) {
  const {title,body,h,fontFamily,accent,secondary,wash,index,elapsed,seconds,motion,captions}=frame;
  ctx.font='700 100px '+fontFamily;
  const key=JSON.stringify([title,body,h,fontFamily,index,captions,ctx.measureText('مدار 123').width]);
  let cached=layouts.get(ctx);
  if(cached?.key!==key) {
    cached={key,data:compose(ctx,frame)};
    layouts.set(ctx,cached);
  }
  const {layout,center,width,gap,tall,right,height,y,headline,paragraph}=cached.data;
  const gentle=motion==='gentle';
  const t=motion==='still'?1:Math.min(1,Math.max(0,elapsed/Math.min(seconds*.4,gentle ? .78 : .48)));
  const enter=1-(1-t)**3;
  const travel=(1-enter)*(gentle ? .55 : 1);
  ctx.fillStyle=accent;
  if(layout==='lead'){
    const w=(tall?300:220)*enter;
    ctx.fillRect(640-w/2,y+height+gap/2,w,tall?12:7);
    ctx.translate(640,center);
    ctx.scale(1-.1*travel,1-.1*travel);
    ctx.translate(-640,-center);
  } else if(layout==='column'){
    ctx.fillRect(1170,y,13,height*enter);
    ctx.translate(52*travel,0);
  } else if(layout==='band'){
    const pad=tall?44:22;
    ctx.fillStyle=wash;
    ctx.fillRect(1280*(1-enter),y-pad,1280*enter,height+2*pad);
    ctx.translate(-42*travel,0);
  } else if(layout==='figure'){
    ctx.translate(0,-56*travel);
  } else {
    const w=1050*enter;
    ctx.fillStyle=secondary;
    ctx.fillRect(1165-w,y-gap,w,4);
    ctx.fillRect(115,y+height+gap,w,4);
    ctx.translate(0,35*travel);
  }
  ctx.textAlign=right?'right':'center';
  function paint(block:ReturnType<typeof fit>,start:number,color:string){
    ctx.font='700 '+block.size+'px '+fontFamily;
    ctx.fillStyle=color;
    block.lines.forEach((line,i)=>ctx.fillText(line,right?1128:640,start+block.step*(i+.74),width));
  }
  ctx.globalAlpha*=1-.5*travel;
  paint(headline,y,paragraph||layout==='focus'?accent:'#fff');
  if(paragraph) paint(paragraph,y+headline.height+gap,'#fff');
}
