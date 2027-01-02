import type { ProductionRef } from './productionRelations';
import type { ProductionInsight } from './productionEvidence';
import { workFocusStage, type WorkFocusStage, type WorkFocusRecordKind } from './workFocus';

export const PRODUCTION_CENTER_KINDS=['news','bulletins','bulletinStories','episodes','programs','tasks','productionCards','requests','media'] as const;
export type ProductionCenterKind=typeof PRODUCTION_CENTER_KINDS[number];
export const PRODUCTION_CENTER_SCREENS=['news','bulletins','episodes','programs','tasks','cards','requests','media'] as const;
export const productionCenterScreen=(kind:ProductionCenterKind)=>kind==='bulletinStories'?'bulletins':kind==='productionCards'?'cards':kind;
export type ProductionCenterFilter={kind?:ProductionCenterKind;station?:string;department?:string;owner?:string;topic?:string;q?:string};
export type ProductionCenterItem={
  ref:ProductionRef;title:string;path:string;status?:string;stage:WorkFocusStage;date?:string;dueAt?:string;
  stationId?:string;departmentId?:string;owner?:{id:string;name:string};insight?:ProductionInsight;
  /** Only checks proven by the authorized record itself. Absence does not establish readiness. */
  plannedAt?:string;checks?:{text?:number;duration?:number;approval?:number};
};
export type ProductionCenterPage={
  scope:{userId:string;dbId:string};items:ProductionCenterItem[];complete:boolean;nextCursor?:string;
  stations:{id:string;name:string}[];departments:{id:string;name:string}[];topics:{id:string;title:string}[];topicsPartial:boolean;
  kinds:ProductionCenterKind[];
};
/** The asset library does not have an editorial workflow status: never infer approval or broadcast. */
export function productionCenterStage(kind:ProductionCenterKind,status?:string):WorkFocusStage{
  return kind==='media'?'unknown':workFocusStage({kind:kind as WorkFocusRecordKind,status});
}
export function productionCenterSourceAllowed(screen:string,can:(permission:string)=>boolean){
  const permissions:Record<string,string[]>={news:['news.view'],bulletins:['rundown.view','bulletins.view','bulletins.edit','bulletins.manage','bulletins.approve','bulletins.import_excel'],
    episodes:['rundown.view','episodes.view','episodes.create','episodes.edit'],programs:['programs.view','programs.manage'],tasks:['tasks.view'],
    cards:['cards.view'],requests:['requests.view','requests.create','requests.manage'],media:['media.view']};
  return permissions[screen]?.some(can)??false;
}
