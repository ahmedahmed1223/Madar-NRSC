// Offline, read-only. Intentionally no DB client, disk output, or app imports other than taskAssigneeId.
import { createHash } from 'node:crypto';
import { taskAssigneeId } from '../src/shared/assignedWork.ts';
const maxLine=1024*1024;
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const incomplete=()=>{throw Error('input');};
const isRecord=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const isOwner=value=>typeof value==='string'&&value.length>0;
const storedId=/^[A-Za-z0-9_.:-]{1,128}$/;
async function* lines(input) {
  let parts=[],length=0;
  for await(const chunk of input) {
    let from=0;
    while(from<chunk.length) {
      const end=chunk.indexOf(10,from);
      const part=chunk.subarray(from,end<0?chunk.length:end);
      length+=part.length;
      if(length>maxLine)incomplete();
      parts.push(part);
      if(end<0)break;
      yield Buffer.concat(parts,length);
      parts=[];length=0;from=end+1;
    }
  }
  if(length>0)incomplete();
}
async function main(input) {
  const counts={rows:0,relationalTombstones:0,softTrash:0,live:0,canonicalOwner:0,aliasOwner:0,unassigned:0,
    invalidOwner:0,conflictingAlias:0,existingIndexSkipsLive:0};
  let expected=null,last=null,finished=false;
  const hash=createHash('sha256');
  for await(const line of lines(input)) {
    if(finished||!line.length)incomplete();
    const value=JSON.parse(decoder.decode(line));
    if(!isRecord(value))incomplete();
    if(expected===null) {
      if(value.type!=='header'||value.format!=='madar-g03-task-audit-v1'||!Number.isSafeInteger(value.rowCount)||value.rowCount<0)incomplete();
      expected=value.rowCount;continue;
    }
    if(value.type==='trailer') {
      if(value.rowCount!==expected||counts.rows!==expected||value.sha256!==hash.digest('hex'))incomplete();
      finished=true;continue;
    }
    if(value.type!=='task'||counts.rows>=expected||typeof value.id!=='string'||!storedId.test(value.id)||
       ![0,1].includes(value.deleted)||typeof value.data!=='string')incomplete();
    const id=Buffer.from(value.id);
    if(last!==null&&Buffer.compare(last,id)>=0)incomplete();
    last=id;
    const data=JSON.parse(value.data);
    if(!isRecord(data))incomplete();
    hash.update(line).update('\n');
    counts.rows++;
    if(value.deleted===1){counts.relationalTombstones++;continue;}
    if(data.deletedAt){counts.softTrash++;continue;}
    counts.live++;
    const owner=taskAssigneeId(data);
    if(isOwner(owner)) {
      if(data.assigneeId===owner)counts.canonicalOwner++; else counts.aliasOwner++;
      if(isOwner(data.assigneeId)&&isOwner(data.assignedToId)&&data.assigneeId!==data.assignedToId)counts.conflictingAlias++;
      // Existing PG partial assignee index only includes missing/null/empty deletedAt,
      // and cannot serve JS legacy fallback where canonical assignee text is absent.
      if(data.assigneeId!==owner||(data.deletedAt!=null&&data.deletedAt!==''))counts.existingIndexSkipsLive++;
    } else if(owner) counts.invalidOwner++;
    else counts.unassigned++;
  }
  if(!finished)incomplete();
  return {status:'framed-audit-only',counts};
}
try {
  process.stdout.write(JSON.stringify(await main(process.stdin))+'\n');
} catch {
  process.stdout.write('{"status":"incomplete"}\n');
  process.exitCode=2;
}
