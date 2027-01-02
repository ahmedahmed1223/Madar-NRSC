import type { NewsroomDatabase } from './db';
import type { AuthContext } from './auth';
import type { ManagementDataset, ManagementMetric, ManagementQuery } from '../shared/managementReports';
import { ALL_USAGE, DEFAULT_USAGE_CONFIG, USAGE_UNITS, summarizeUserUsage, type UsageUnit } from '../shared/userUsageReport';
import { usageStationSummary } from '../shared/usageStationSummary';
import { readUserUsageReport } from './userUsageReport';

/** A row is one authorized account. Counts and totals use the same snapshot as the activity report. */
export async function usageManagement(db:NewsroomDatabase, auth:AuthContext, query:ManagementQuery): Promise<ManagementDataset> {
  const {from,to,unit,employee,department} = query;
  const stations = query.employeeStations.length && query.stations.length
    ? query.stations.filter(s => query.employeeStations.includes(s))
    : query.employeeStations.length ? query.employeeStations : query.stations;
  if ((unit && !Object.hasOwn(USAGE_UNITS,unit)) ||
      (!stations.length && query.employeeStations.length && query.stations.length)) throw new Error('scope');
  const source = await readUserUsageReport(db,auth,{
    from,to,stationId:ALL_USAGE,stationIds:stations,employeeId:employee || undefined,departmentId:department || ALL_USAGE,
    unit:(unit || undefined) as UsageUnit | undefined,
  },Date.parse(query.asOf),query.aiEnabled,query.oversight,query.zone);
  if (typeof source === 'string') throw new Error(source);
  const work = source.work ?? {available:false};
  const summary = summarizeUserUsage(source,work,DEFAULT_USAGE_CONFIG);
  const rank = new Map(work.available ? work.rows.map(r=>[r.id,r]) : []);
  const {counts:c} = summary;
  const metrics:ManagementMetric[] = [
    { id:'enabled', label:'الحسابات المفعّلة',value:c.enabled },
    { id:'logged', label:'دخلوا في الفترة', value:c.logged },
    { id:'loginPercent', label:'نسبة الدخول من المفعّلين', value:summary.loginPercent,unit:'٪' },
    { id:'never', label:'بلا دخول محفوظ',value:source.loginComplete ? c.never : null },
    { id:'active7', label:'نشطون في آخر ٧ أيام',value:c.active7 },
    { id:'active30', label:'نشطون في آخر ٣٠ يومًا',value:c.active30 },
    { id:'events', label:'عمليات وظيفية مسجّلة',value:summary.activityTotal },
    { id:'days', label:'أيام نشاط مختلفة',value:source.activityDateCount ?? null },
    { id:'records', label:'سجلات العمل',value:summary.workTotals?.total ?? null },
    { id:'owners', label:'أصحاب سجلات',value:work.available ? summary.workAccounts : null },
    { id:'counted', label:'إنجازات محتسبة',value:summary.workTotals?.counted ?? null },
    { id:'contributors', label:'أصحاب إنجازات محتسبة',value:work.available ? summary.countedAccounts : null },
    { id:'empty', label:'مفعّلون بلا سجل',value:work.available ? summary.noRecords.length : null },
    { id:'notCounted', label:'مفعّلون بلا إنجاز محتسب',value:work.available ? summary.noCounted.length : null },
    ...summary.moduleStats.map(u=>({id:'module-'+u.key,label:u.name,value:u.total || null})),
  ];
  const date = (at?:string|null)=>at ? new Date(at).toLocaleString('ar',{timeZone:source.zone,calendar:'gregory'}) : '—';
  const rows = source.users.map(u=>{
    const item = rank.get(u.id);
    const memberships = [
      ...(u.enabled ? ['enabled','loginPercent',...(u.loggedIn ? ['logged'] : []),
        ...(u.neverLoggedIn ? ['never'] : []),...(u.active7 ? ['active7'] : []),...(u.active30 ? ['active30'] : []),
        ...(work.available && !item?.total ? ['empty'] : []),...(work.available && !item?.counted ? ['notCounted'] : [])] : []),
      ...(u.activityCount ? ['events','days'] : []),...(item?.total ? ['records','owners'] : []),
      ...(item?.counted ? ['counted','contributors'] : []),
      ...Object.keys(u.modules ?? {}).map(k=>'module-'+k),
    ];
    return {
      administrative:query.affiliation?.(query.asOf, u.id, u.departmentId),
      id:u.id,at:u.lastActivity || '', actor:u.name,station:u.station,department:u.department,metrics:memberships,
      cells:[u.name,u.station,u.department,u.enabled ? 'مفعّل' : 'معطّل',date(u.lastLoginInPeriod),date(u.lastLoginRecorded),
        u.active7 ? 'نعم' : '—',u.active30 ? 'نعم' : '—',u.activityCount,u.activityDays,
        work.available ? item?.total ?? 0 : '—',work.available ? item?.counted ?? 0 : '—',
        ...summary.moduleStats.map(stat=>stat.total ? u.modules?.[stat.key] ?? 0 : '—')],
    };
  });
  const dataset = {
    metrics, rows, partial:!source.loginComplete || !source.activityComplete, exportable:source.canExport,
    columns:['الموظف','المحطة الحالية','القسم الحالي','الحساب','دخول الفترة','آخر دخول محفوظ','٧ أيام','٣٠ يومًا',
      'العمليات','أيام النشاط','السجلات','المحتسب',...summary.moduleStats.map(u=>u.name)],
    notes:[...usageStationSummary(source,work,DEFAULT_USAGE_CONFIG),
      'كل سطر يمثل حسابًا. التاريخ هو آخر عملية مسجّلة خلال الفترة. أيام النشاط تُحسب دون جمع اليوم المشترك.',
      'فلتر الوحدة يخص النشاط الوظيفي فقط. الشرطة تعني غياب الدليل أو عدم إتاحة المصدر.'],
  };
  return dataset;
}
