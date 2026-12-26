import { subtitles,timeline,type Project } from './project';

// A hand-off for editorial archiving, deliberately excluding the working
// draft, assistant prompts, unrendered sources, map original and audio stems.
export async function deliveryArchive(file:File,project:Project,permitted:()=>boolean) {
  if (!permitted() || !file.size || file.size > 96*1024*1024 || !['video/mp4','video/webm'].includes(file.type)) throw Error();
  const Zip = (await import('jszip')).default;
  const archive = new Zip();
  const video = file.type === 'video/mp4' ? 'video.mp4' : 'video.webm';
  const notes = {
    title:project.title, source:project.source, training:project.sample,
    durationSeconds:project.duration, aspect:project.aspect ?? '16:9',video,
    audioCredit:project.audioCredit?.trim() || undefined,
    mapCredit:project.shots?.some(s => s.kind === 'map') ? project.map?.credit : undefined,
    scenes:timeline(project).map(({shot,start,end}) => ({kind:shot.kind,start,end})),
  };
  archive.file(video,await file.arrayBuffer());
  archive.file('subtitles.srt',subtitles(project));
  archive.file('metadata.json',JSON.stringify(notes,null,2));
  const output = await archive.generateAsync({type:'uint8array'});
  if (!permitted()) throw Error();
  return new Blob([new Uint8Array(output)],{type:'application/zip'});
}
