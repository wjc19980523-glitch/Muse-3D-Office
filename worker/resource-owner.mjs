// Read-only local inventory. Never send paths, job identifiers, employee names or projects.
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { home } from './process.mjs';

import { employeeLabel } from './store.mjs';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const inspect=p=>lstatSync(p,{throwIfNoEntry:false});
const dateCN=t=>new Date(t+28800000).toISOString().slice(0,10);
function walk(path,total,rows,jobs,kind,depth=0){
  const stat=inspect(path);
  if(!stat||stat.isSymbolicLink()||!stat.isDirectory())return;
  if(depth>48)throw Error('目录过深');
  for(const entry of readdirSync(path,{withFileTypes:true})){
    if(entry.isSymbolicLink())continue;
    const full=join(path,entry.name),info=inspect(full);
    if(!info||info.isSymbolicLink()||info.dev!==stat.dev)continue;
    if(info.isFile()){
      total.files++;total.bytes+=info.size;
    }else if(info.isDirectory()){
      const part={files:0,bytes:0};
      walk(full,part,rows,jobs,kind,depth+1);
      total.files+=part.files;total.bytes+=part.bytes;
      if(depth===0&&uuid.test(entry.name)){
        const j=jobs.get(entry.name);
        rows.push({kind,id:entry.name,...part,date:dateCN(j?.time??info.mtimeMs),
          employee:j?employeeLabel(j.target):'较早任务',
          project:/^[a-z][a-z0-9-]{0,31}$/.test(j?.project??'')?j.project:'-'});
      }
    }
  }
}
export function inventory(root,jobs=new Map()){
  const rows=[],results={files:0,bytes:0},copies={files:0,bytes:0};
  if(!inspect(root)?.isDirectory()||inspect(root).isSymbolicLink())throw Error('本机目录无效');
  walk(join(root,'成果'),results,rows,jobs,'成果');
  walk(join(root,'project-backups'),copies,rows,jobs,'备份');
  rows.sort((a,b)=>b.date.localeCompare(a.date));
  return {rows,totals:{files:String(results.files),bytes:String(results.bytes),
    backupFiles:String(copies.files),backupBytes:String(copies.bytes)}};
}
export async function ownerCode(root=home,makeChannel){
  makeChannel??=(await import('./channel.mjs')).channel;
  const dbPath=join(root,'dispatch.sqlite');
  if(!inspect(dbPath)?.isFile()||inspect(dbPath).isSymbolicLink()||inspect(join(root,'revoke.flag')))throw Error('无效配对');
  const db=new DatabaseSync(dbPath,{readOnly:true,timeout:2500});
  let key,jobs;
  try{
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;');
    key=db.prepare("SELECT json_extract(value,'$.publicKey') AS k FROM settings WHERE name='key'").get()?.k;
    const grant=db.prepare("SELECT json_extract(value,'$.until') AS expires FROM settings WHERE name='grant'").get();
    if(!key||!(grant?.expires>Date.now()))throw Error('配对不可用');
    jobs=new Map(db.prepare("SELECT id,time,json_extract(payload,'$.target') AS target,json_extract(payload,'$.project') AS project FROM jobs").all().map(j=>[j.id,j]));
  }finally{db.close()}
  const {rows,totals}=inventory(root,jobs);
  const {code,expiresAt}=await makeChannel(key)('resource-code',totals);
  return {code,expiresAt,rows};
}
if(import.meta.main){
  try{
    if(process.platform!=='win32'||process.argv.length!==2||process.stdout.isTTY)throw Error();
    process.stdout.write(JSON.stringify(await ownerCode()));
  }catch{
    process.exitCode=1;
  }
}
