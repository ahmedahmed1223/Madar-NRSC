// Diagnostic branch only: aggregate timing/reason events, never principals,
// query texts, passwords, cookie/session IDs, addresses or result payloads.
type Reason = 'presenceDue'|'invalidAuthority'|'invalidAge'|'planUnsupported'|'oversized'|'nativeEligible'|'touchCandidate'|'touchIncumbent';
type Trace = { reason: Reason; at: number; age?: number };
export type PresenceWindow = { name:string; start:number; end:number };
const enabled = process.env.MADAR_SEARCH_PRESENCE_DIAGNOSTIC==='1' && process.env.GITHUB_ACTIONS==='true' &&
  process.env.NODE_ENV==='test' && /^postgresql:\/\/madar_search:madar_search@127\.0\.0\.1:\d+\/madar_search$/.test(process.env.POSTGRES_TEST_URL??'');
const traces: Trace[]=[];
export function recordSearchPresence(reason:Reason, age?:number) {
  if (enabled && traces.length<100000) traces.push({reason,at:performance.now(),...(Number.isFinite(age)?{age}: {})});
}
export function resetSearchPresence() { traces.length=0; }
export function summarizeSearchPresence(windows:PresenceWindow[]) {
  if(!enabled)throw new Error('Presence diagnostics require disposable GitHub fixture');
  const summarize=(events:Trace[])=>{
    const counts:Record<string,number>={};
    for(const event of events) counts[event.reason]=(counts[event.reason]??0)+1;
    const ages=events.filter(e=>e.reason==='presenceDue' && e.age!==undefined).map(e=>e.age!);
    return {counts,presenceAgeMs:ages.length?{min:Math.round(Math.min(...ages)),max:Math.round(Math.max(...ages))}:null};
  };
  return {total:summarize(traces),phases:windows.map(w=>({name:w.name,durationMs:Math.round(w.end-w.start),...summarize(traces.filter(e=>e.at>=w.start&&e.at<w.end))})),
    outside:summarize(traces.filter(e=>!windows.some(w=>e.at>=w.start&&e.at<w.end)))};
}
