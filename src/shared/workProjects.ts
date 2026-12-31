import type { EditorialTask } from '../types';
import type { ProductionRef,RelatedProductionItem } from './productionRelations';
export const PROJECT_TYPES=['GENERAL','EDITORIAL','TECHNICAL','ADMINISTRATIVE','TRAINING'] as const;
export const PROJECT_STATUSES=['PLANNED','ACTIVE','ON_HOLD','COMPLETED','ARCHIVED'] as const;
export const PROJECT_COLUMNS=['TODO','IN_PROGRESS','IN_REVIEW','BLOCKED','COMPLETED','CANCELLED'] as const;
export type ProjectColumnStatus=typeof PROJECT_COLUMNS[number];
export type ProjectColumn={status:ProjectColumnStatus;label:string};
export type ProjectRef=ProductionRef|{kind:'workFocus';id:string};
export type ProjectDraft={name:string;goal:string;stationId:string;departmentId?:string;ownerId:string;memberIds:string[];status:typeof PROJECT_STATUSES[number];type:typeof PROJECT_TYPES[number];startsOn:string;endsOn:string;columns?:ProjectColumn[]};
export type WorkProject=ProjectDraft&{id:string;revision:number;createdAt:string;updatedAt:string;canManage:boolean};
export type ProjectDetail={project:WorkProject;tasks:Pick<EditorialTask,'id'|'title'|'status'|'dueDate'>[];links:Omit<RelatedProductionItem,'relations'>[];focusLinks:{id:string;title:string;path:string}[];metrics:{visible:number;completed:number;overdue:number;partial:boolean};scope:{userId:string;dbId:string}};
export type ProjectPage={items:WorkProject[];complete:boolean;scope:{userId:string;dbId:string};stations:{id:string;name:string}[];departments:{id:string;name:string}[];canCreate:boolean};
export const PROJECT_TYPE_LABELS={GENERAL:'عام',EDITORIAL:'إنتاج وتحرير',TECHNICAL:'تقني',ADMINISTRATIVE:'إداري',TRAINING:'تدريب'} as const;
export const PROJECT_STATUS_LABELS={PLANNED:'مخطط',ACTIVE:'جارٍ',ON_HOLD:'متوقف',COMPLETED:'مكتمل',ARCHIVED:'مؤرشف'} as const;

export const PROJECT_TEMPLATES:Record<ProjectDraft['type'],readonly string[]>={
 GENERAL:['مطلوب','قيد التنفيذ','مراجعة','متوقف','مكتمل','ملغى'],
 EDITORIAL:['أفكار وتكليف','إعداد وإنتاج','تحرير واعتماد','بانتظار مادة','مكتمل ومعتمد','ملغى'],
 TECHNICAL:['طلب صيانة','تنفيذ','فحص الجودة','بانتظار مورد','تم الإصلاح','ملغى'],
 ADMINISTRATIVE:['طلبات','معالجة','اعتماد','بانتظار استجابة','منجز','ملغى'],
 TRAINING:['تخطيط التدريب','التجهيز والتنفيذ','تقييم','بانتظار اعتماد','مكتمل','ملغى'],
};
export const templateColumns=(type:ProjectDraft['type']):ProjectColumn[]=>PROJECT_COLUMNS.map((status,i)=>({status,label:PROJECT_TEMPLATES[type][i]}));
