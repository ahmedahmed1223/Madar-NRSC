import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import type { LeaveOffer, LeaveRequest } from '../../src/shared/rosterLeaves';

const route = '/api/v1/roster-leaves';
const headers = { 'X-NRCS-Client': 'web' };
const dates = { from: '2099-02-01', to: '2099-02-02' };
const night = { ...dates, start: '22:00', end: '06:00', type: 'SICK', reason: 'private-medical' };
const scope = { stationId: 'gaza', departmentId: 'newsroom' };
async function fixture() {
  const server = await createTestServer();
  const { app, db } = server;
  const admin = await loginAgent(app, 'admin@akhbar.tv');
  const employee = async (id: string) => {
    const row = db.getRow('users', id)!;
    db.writeRow('users', id, { ...row.d, ...scope, role:'JOURNALIST', customPermissions:['!roster.manage'] }, row.p, null);
    return loginAgent(app, row.d.email);
  };
  const owner = await employee('usr-3');
  const peer = await employee('usr-2');
  const entry = { ...scope, userId:'usr-3', userName:'Employee', date: dates.from, shift:'NIGHT', id:'night-id' };
  db.writeRow('roster', entry.id, entry, 0, null);
  const submit = async () => (await owner.post(route).set(headers).send(night).expect(201)).body as LeaveRequest;
  const review = async () => (await admin.get(route).query({...scope, ...dates}).expect(200)).body.rows.find((r:LeaveRequest)=>r.userId === entry.userId) as LeaveRequest;
  const offer = async (id: string) => (await admin.patch(route+'/'+id).set(headers).send({action:'OFFER',userId:'usr-2',shiftId:entry.id}).expect(200)).body.offers.at(-1) as LeaveOffer;
  return { ...server, admin, owner, peer, entry, submit, review, offer };
}

it('keeps replacement consent private, scoped to one shift and separate from roster publication', async () => {
  const { close, db, admin, owner, peer, entry, submit, review, offer } = await fixture();
  try {
    await owner.post(route).set(headers).send({...night,end:'07:00'}).expect(400);
    const { id } = await submit();
    const path = route+'/'+id;
    await admin.put('/api/v1/roster-center/policy').set(headers).send({...scope,policy:{
      mode:'flex', workingDays:[0,1,2,3,4,5,6], restDays:[], minCoverage:2, delegateUserIds:[],
    }}).expect(200);
    const preview = await review();
    expect(preview.affectedShifts![0]).toMatchObject({beforeCoverage:1,remainingCoverage:0,minimumCoverage:2});
    const first = await offer(id);
    expect((await owner.get(route).query(dates)).text).not.toContain(first.id);
    const mine = await peer.get(route).query(dates).expect(200);
    expect(mine.body.offers).toEqual([first]);
    expect(mine.text).not.toContain(night.reason);
    await admin.patch(path).set(headers).send({action:'ACCEPT_OFFER',offerId:first.id}).expect(404);
    await admin.patch(path).set(headers).send({action:'APPROVE'}).expect(409);
    await peer.patch(path).set(headers).send({action:'DECLINE_OFFER',offerId:first.id}).expect(200);
    const second = await offer(id);
    await peer.patch(path).set(headers).send({action:'ACCEPT_OFFER',offerId:first.id}).expect(409);
    const accepted = await peer.patch(path).set(headers).send({action:'ACCEPT_OFFER',offerId:second.id}).expect(200);
    expect(accepted.text).not.toContain(night.reason);
    expect(accepted.body.offer.status).toBe('ACCEPTED');
    expect((await review()).status).toBe('PENDING');
    await admin.patch(path).set(headers).send({action:'APPROVE',impactRevision:preview.impactRevision}).expect(409);
    const current = await review();
    await admin.patch(path).set(headers).send({action:'APPROVE',impactRevision:current.impactRevision}).expect(200);
    expect(db.getRow('roster',entry.id)?.d).toEqual(entry);
    expect((await peer.get(route).query(dates)).body.offers.at(-1).leaveStatus).toBe('APPROVED');
    await owner.patch(path).set(headers).send({action:'REQUEST_CANCEL',note:'private'}).expect(200);
    await owner.patch(path).set(headers).send({action:'APPROVE_CANCEL'}).expect(403);
    await admin.patch(path).set(headers).send({action:'REJECT_CANCEL',note:'no'}).expect(200);
    expect((await review()).status).toBe('APPROVED');
    await owner.patch(path).set(headers).send({action:'REQUEST_CANCEL'}).expect(200);
    await admin.patch(path).set(headers).send({action:'APPROVE_CANCEL'}).expect(200);
    expect((await review()).status).toBe('CANCELLED');
    expect((await peer.get(route).query(dates)).body.offers.at(-1).status).toBe('CANCELLED');
    expect((await owner.get(route+'/availability').query(dates)).body.rows).toEqual([]);
  } finally { close(); }
});

it('rechecks next-day assignments, leave, shifted hours and department membership after consent', async () => {
  const { close, db, admin, peer, entry, submit, review, offer } = await fixture();
  try {
    const { id } = await submit();
    const path = route+'/'+id;
    const { id: offerId } = await offer(id);
    await peer.patch(path).set(headers).send({action:'ACCEPT_OFFER',offerId}).expect(200);
    const approve = () => admin.patch(path).set(headers).send({action:'APPROVE'});
    db.writeRow('roster','overlap',{...entry,id:'overlap',date:dates.to,userId:'usr-2',startTime:'05:00',endTime:'08:00'},1,null);
    await approve().expect(409);
    db.deleteRow('roster','overlap',null);
    db.writeRow('roster',entry.id,{...entry,startTime:'23:00',endTime:'05:00'},0,null);
    await approve().expect(409);
    db.writeRow('roster',entry.id,entry,0,null);
    const other = await peer.post(route).set(headers).send({from:dates.to,to:dates.to,type:'ANNUAL'}).expect(201);
    await admin.patch(route+'/'+other.body.id).set(headers).send({action:'APPROVE'}).expect(200);
    await approve().expect(409);
    const user = db.getRow('users','usr-2')!;
    db.writeRow('users',user.id,{...user.d,departmentId:'montage'},user.p,null);
    expect((await peer.get(route).query(dates)).body.offers).toEqual([]);
    await approve().expect(409);
    expect((await review()).status).toBe('PENDING');
  } finally { close(); }
});

it('does not expose foreign shifts or candidates and permits cancelling an obsolete offer', async () => {
  const {close, db, admin, entry, submit, review, offer} = await fixture();
  try {
    const { id } = await submit();
    const path = route+'/'+id;
    db.writeRow('roster','foreign',{...entry,id:'foreign',stationId:'beirut',shiftLabel:'hidden-foreign'},1,null);
    const user = db.getRow('users','usr-2')!;
    db.writeRow('users', user.id, {...user.d, stationId:'beirut'}, user.p, null);
    const preview = await review();
    expect(preview.affectedShifts?.map(s=>s.id)).toEqual([entry.id]);
    expect(JSON.stringify(preview)).not.toContain('hidden-foreign');
    expect(preview.affectedShifts?.[0].alternatives?.some(u=>u.id===user.id)).toBe(false);
    await admin.patch(path).set(headers).send({action:'OFFER',userId:user.id,shiftId:entry.id}).expect(409);
    db.writeRow('users',user.id,user.d,user.p,null);
    await admin.patch(path).set(headers).send({action:'OFFER',userId:user.id,shiftId:'foreign'}).expect(409);
    const pending = await offer(id);
    db.deleteRow('roster',entry.id,null);
    await admin.patch(path).set(headers).send({action:'CANCEL_OFFER',offerId:pending.id}).expect(200);
    expect((await review()).offers?.[0].status).toBe('CANCELLED');
  } finally { close(); }
});

it('batches metadata reads and projects the roster once for multiple requests in the same department', async () => {
  const {close, db, admin, owner, submit} = await fixture();
  try {
    await submit();
    for (let date = 3; date <= 9; date++) {
      const from='2099-02-0'+date;
      await owner.post(route).set(headers).send({from,to:from,type:'OTHER'}).expect(201);
    }
    const reads = vi.spyOn(db,'metadataForKeys');
    const list = vi.spyOn(db,'listCollection');
    const result=await admin.get(route).query({...scope,from:dates.from,to:'2099-02-09'}).expect(200);
    expect(result.body.rows).toHaveLength(8);
    expect(list.mock.calls.filter(([name])=>name==='roster')).toHaveLength(1);
    expect(reads.mock.calls.length).toBeLessThanOrEqual(2);
  } finally { close(); }
});
