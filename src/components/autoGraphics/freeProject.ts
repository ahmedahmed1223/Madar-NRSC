import { fitDuration, projectSchema, type Project, type Shot } from './project';
import type { Photo } from './photo';
import { splitSlideLines } from './slideStyle';

export type FreeBrief = {
  text:string; title:string; source:string; duration:number;
  photos:Photo['image'][]; aspect:NonNullable<Project['aspect']>;
};

// Start a separate draft. No active project, provider history, training data or
// local file names are part of the brief. A pipe is ordinary text in this mode.
export function freeProject(brief:FreeBrief):Project {
  const {duration,aspect,photos}=brief;
  const text=brief.text.trim();
  const lines=text ? splitSlideLines(text,true) : [];
  const count=Math.max(lines.length,photos.length);
  if (!count) throw Error('أدخل نصًا أو اختر صورة للبدء.');
  if (photos.length>8) throw Error('اختر ثماني صور على الأكثر.');
  if (!Number.isInteger(duration) || duration<6 || duration>90 || count>duration)
    throw Error('اختر من ٦ إلى ٩٠ ثانية، وثانية واحدة على الأقل لكل مشهد.');
  const source=brief.source.trim() || photos[0]?.credit.trim() || 'مسودة محلية';
  const title=brief.title.trim() || (lines[0] && lines[0].length<=72 ? lines[0] : photos.length?'جولة مصوّرة':'ملخّص');
  const shots=lines.map((line):Shot=>{
    const useHeading=!brief.title.trim() && line.length<=72;
    return {kind:'text',heading:useHeading?line:'',text:useHeading?'':line,seconds:1};
  });
  const result=projectSchema.safeParse({
    version:1,title,source,duration,aspect,shots:photoSequence(shots,photos,duration),
    storyboard:text?{text,source,kind:'end'}:undefined,
    typeface:'madar',slideStyle:'news',style:'sea',fade:true,motion:'gentle',
    sample:false,prompt:'',script:'',volume:25,duck:true,intro:'',outro:'',
    tablePending:true,rows:[{name:'أ',value:'0'},{name:'ب',value:'0'}],
  });
  if(!result.success) throw Error('راجع النص ومصدر الصور قبل إنشاء المسودة.');
  return result.data;
}

// Anchor supplied images by index. The storyboard gateway receives only the
// reviewed text, and can neither replace a photograph nor invent its credit.
export function photoSequence(shots:Shot[],photos:FreeBrief['photos'],duration:number) {
  const result=shots.slice();
  photos.forEach((image,i)=>{
    result[i]={...(shots[i]??{heading:'',text:'',seconds:1}),kind:'photo',
      photo:{image,x:.5,y:.5,position:'bottom',motion:i%2?'out':'in'}};
  });
  return fitDuration(result,duration);
}
