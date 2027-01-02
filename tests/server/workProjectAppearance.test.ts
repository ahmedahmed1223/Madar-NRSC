import {expect,it} from 'vitest';
import {createTestServer,loginAgent} from '../helpers';

it('rechecks project cover station, media access, file type and removal on every projection',async()=>{
 const {app,db,close}=await createTestServer();
 try{
  const settings=db.getRow('settings','singleton')!;
  db.writeRow('settings','singleton',{...settings.d,stations:[{id:'gaza',name:'غزة',linkedIds:[]},{id:'beirut',name:'بيروت',linkedIds:[]}]},settings.p,null);
  const staff=db.getRow('users','usr-3')!;
  db.writeRow('users',staff.id,{...staff.d,stationId:'gaza',stationScopeIds:['gaza'],customPermissions:['projects.view','!media.view']},staff.p,null);
  const admin=await loginAgent(app,'admin@akhbar.tv'),member=await loginAgent(app,staff.d.email);
  const path='/api/v1/work-projects',header=['X-NRCS-Client','web'] as const;
  const photo={id:'photo',mediaType:'IMAGE',fileName:'training.png',stationId:'gaza',url:'/api/v1/media/files/cover-file'};
  db.insertUpload({id:'cover-file',storedName:'cover.png',originalName:'cover.png',mimeType:'image/png',sizeBytes:200,uploadedBy:'usr-1',scope:'media',createdAt:new Date().toISOString()});
  db.writeRow('media',photo.id,photo,1,null);
  db.writeRow('mediaFolders','other-folder',{id:'other-folder',stationId:'beirut',name:'خاص',ownerId:'usr-1'},0,null);
  db.writeRow('media','wrong-folder',{...photo,id:'wrong-folder',folderId:'other-folder'},1,null);
  for(const other of [{id:'remote',url:'https://example.invalid/cover.png'},{id:'private',privateMessageMedia:{messageId:'private'}},
   {id:'other',stationId:'beirut'},{id:'video',mediaType:'VIDEO'},{id:'missing',url:'/api/v1/media/files/no-upload'}])
   db.writeRow('media',other.id,{...photo,...other},2,null);
  const draft={name:'تدريب',goal:'',stationId:'gaza',ownerId:'usr-1',memberIds:['usr-3'],status:'ACTIVE',type:'GENERAL',startsOn:'2026-01-01',endsOn:'2027-01-01'};
  const create=(appearance:object)=>admin.post(path).set(...header).send({...draft,appearance});
  const appearance={accent:'teal',coverId:'photo'};
  const project=(await create(appearance).expect(201)).body;
  expect(project.appearance).toEqual(appearance);
  expect(project.coverPreview).toBe(photo.url+'/thumbnail');
  const query={station:'gaza',ids:['photo','remote','private','video','other','missing']};
  const choices=(await admin.post(path+'/covers').set(...header).send(query).expect(200)).body;
  expect(choices.items).toEqual([{id:'photo',title:'training.png',preview:photo.url+'/thumbnail'}]);
  await member.post(path+'/covers').set(...header).send(query).expect(403);
  await create({accent:'url(https://example.invalid)'}).expect(400);
  await create({...appearance,coverPreview:photo.url}).expect(400);
  for(const coverId of ['remote','private','other','video','missing','unknown','wrong-folder'])await create({...appearance,coverId}).expect(422);
  const detail=path+'/'+project.id;
  for(const endpoint of [path,detail]){
   const response=await member.get(endpoint).expect(200);
   expect(response.text).not.toMatch(/photo|cover-file|coverId|coverPreview/);
   expect(response.text).toContain('teal');
  }
  await admin.patch(detail).set(...header).send({revision:1,appearance:{...appearance,coverId:'other'}}).expect(422);
  const updated=(await admin.patch(detail).set(...header).send({revision:1,appearance:{accent:'blue'}}).expect(200)).body;
  expect(updated.appearance.coverId).toBe(photo.id);
  db.writeRow('media',photo.id,{...photo,deletedAt:new Date().toISOString()},1,null);
  expect((await admin.get(detail).expect(200)).text).not.toMatch(/photo|cover-file|coverId|coverPreview/);
  await admin.patch(detail).set(...header).send({revision:2,appearance:{accent:'blue',coverId:null}}).expect(200);
 }finally{await close();}
});
