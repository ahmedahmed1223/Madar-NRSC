import { expect,it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NewsroomDatabase } from '../../src/server/db';
import { seedDatabase } from '../../src/server/seed';
import { loadConfig } from '../../src/server/config';
it('adds only new presets to an existing customized catalog and does not overwrite or replay them', async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'madar-template-qa-'));
  const db=new NewsroomDatabase(dir);
  try{
    const config=loadConfig({NODE_ENV:'test',DATA_DIR:dir,SEED_DEMO_DATA:'false',BACKUP_INTERVAL_HOURS:'0'});
    db.setMeta('workflow_templates_seeded','1');db.setMeta('workflow_templates_catalog_2','1');
    db.writeRow('workflowTemplates','wft-field',{id:'wft-field',name:'قالبنا المعتمد',archived:true},1,null);
    db.writeRow('workflowTemplates','wft-vertical-reel',{id:'wft-vertical-reel',name:'نسخة مؤسسة مخصصة'},2,null);
    await seedDatabase(db,config);
    expect(db.getMeta('workflow_templates_catalog_3')).toBe('1');
    expect(db.getRow('workflowTemplates','wft-field')?.d).toMatchObject({name:'قالبنا المعتمد',archived:true});
    expect(db.getRow('workflowTemplates','wft-vertical-reel')?.d.name).toBe('نسخة مؤسسة مخصصة');
    expect(db.getRow('workflowTemplates','wft-short-news')?.d.name).toBe('خبر قصير');
    const before=db.listCollection('workflowTemplates');
    expect(before).toHaveLength(6);
    await seedDatabase(db,config);
    expect(db.listCollection('workflowTemplates')).toEqual(before);
  } finally {db.close();fs.rmSync(dir,{recursive:true,force:true});}
});
