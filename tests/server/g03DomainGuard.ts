import { Client } from "pg";
import { realpath,readFile,stat } from "node:fs/promises";
import path from "node:path";
/** Attestation is read-only and precedes even the app fixture's schema creation. */
export async function assertOwnedCluster(url:string,nonce:string) {
  const reject=()=>{throw Error('Fixture ownership not verified');};
  if(url!=='postgresql://agent@127.0.0.1:56549/postgres'||!(/^[a-f0-9]{32}$/.test(nonce)))return reject();
  const dir=process.env.MADAR_G03_CLUSTER_DIR, root=process.env.MADAR_G03_DISK_ROOT;
  if(!dir||!root||path.basename(dir)!=='db'||!/^madar-g03-domain\.[A-Za-z0-9]+$/.test(path.basename(path.dirname(dir)))||
     path.dirname(path.dirname(dir))!==await realpath(root)||await realpath(dir)!==dir)return reject();
  const mark=path.join(path.dirname(dir),'.owner');
  if((await stat(mark)).mode&0o077||(await readFile(mark,'utf8')).trim()!==nonce)return reject();
  const pg=new Client({connectionString:url});
  await pg.connect();
  try {
    const result=(await pg.query("SELECT current_database() AS db,current_setting('data_directory') AS dir,current_setting('server_version_num') AS version")).rows[0];
    if(result.db!=='postgres'||result.dir!==dir||!/^19/.test(result.version))return reject();
  } finally {await pg.end();}
}


export function fixtureOptIn(env:Record<string,string|undefined>) {
  const {MADAR_G03_DOMAIN_URL:url,MADAR_G03_OWNER_NONCE:nonce,MADAR_G03_CLUSTER_DIR:cluster,MADAR_G03_DISK_ROOT:root}=env;
  if([url,nonce,cluster,root].every(value=>value===undefined))return null;
  if(!url||!nonce||!cluster||!root)throw Error('Incomplete G03 fixture opt-in; no database was contacted');
  return {url,nonce};
}
