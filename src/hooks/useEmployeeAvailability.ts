import { useEffect, useMemo, useState } from 'react';
import { apiFetch, ApiError } from '../services/http';
import { dataStore } from '../services/dataStore';
import { useLiveData } from './useLiveData';
import { useOnlineStatus } from './useOnlineStatus';
import { stateLabel, type CandidateStates } from '../shared/employeeAvailability';

type State<T> = { key:string; data?:T; error?:string; reading:boolean; forbidden?:boolean };

/** No persisted cache. Drop the previous account's snapshot synchronously, retain stale data only for a transient error. */
export function useEmployeeAvailability<T>(actorId:string,query:string,enabled=true,refreshToken=0) {
  const entry=dataStore.workspaceEntryScope(actorId);
  const revision=useLiveData(['users','roles','settings']);
  const {isOnline}=useOnlineStatus();
  const [manual,refresh]=useState(0);
  const [state,set]=useState<State<T>>();
  const key=JSON.stringify([entry,actorId,query,revision,enabled]);
  useEffect(()=>{
    if(!enabled||!entry){set(undefined);return;}
    const controller=new AbortController();
    let loading=false;
    const valid=()=>!controller.signal.aborted&&entry===dataStore.workspaceEntryScope(actorId);
    const load=async()=>{
      if(loading||document.hidden||!valid()||!isOnline)return;
      loading=true;
      set(prev=>({...prev?.key===key?prev:undefined,key,reading:true}));
      try {
        const {data}=await apiFetch<{data:T}>('/api/v1/reports/availability?'+query,{signal:controller.signal,cache:'no-store'});
        if(valid())set({key,data,reading:false});
      } catch(e) {
        if(!valid())return;
        const denied=e instanceof ApiError&&e.status>=400&&e.status<500;
        const forbidden=e instanceof ApiError&&[401,403,404].includes(e.status);
        set(prev=>({key,reading:false,forbidden,data:!denied&&prev?.key===key?prev.data:undefined,
          error:forbidden?'هذه البيانات خارج نطاق متابعة الدوام.':
            e instanceof ApiError&&e.status===400?'تحقق من التاريخ والفلاتر المختارة.':'تعذّر تحديث البيانات.'}));
      } finally { loading=false; }
    };
    void load();
    const timer=window.setInterval(load,60_000);
    document.addEventListener('visibilitychange',load);
    return ()=>{controller.abort();window.clearInterval(timer);document.removeEventListener('visibilitychange',load);};
  },[actorId,key,enabled,entry,query,isOnline,manual,refreshToken]);
  const current=state?.key===key?state:undefined;
  return {data:current?.data,error:enabled&&!isOnline?'انقطع الاتصال.':current?.error,
    forbidden:!!current?.forbidden,reading:enabled&&isOnline&&(current?.reading??true),reload:()=>refresh(x=>x+1),
    invalidate:()=>{set(undefined);refresh(x=>x+1);}};
}

export function useCandidateAvailability(actorId:string,enabled:boolean) {
  const {data,error}=useEmployeeAvailability<CandidateStates>(actorId,'picker=1',enabled);
  return useMemo(()=>new Map((error?[]:data?.rows??[]).map(row=>[row.id,stateLabel(row)])),[data,error]);
}
