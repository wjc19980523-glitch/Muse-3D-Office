// 仅 Windows。项目记忆按登记代次和配对隔离，永不放入中转明文或用量表。
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {validId} from '../execution.mjs';
import {restoreVersion,restoreChain,indexProject} from './project.mjs';
import {compact} from './scope.mjs';
import {applyBatch,materialize} from './requirements.mjs';
const check=(ok,message='开发检查点无效或已变化')=>{if(!ok)throw Error(message)};
function privateDatabase(home,name){
 const path=join(home,name);
 const h=fs.lstatSync(home);
 check(h.isDirectory()&&!h.isSymbolicLink()&&fs.realpathSync.native(home)===home);
 for(const suffix of ['','-journal','-wal','-shm']){
   const p=path+suffix,st=fs.lstatSync(p,{throwIfNoEntry:false});
   if(st)check(st.isFile()&&st.nlink===1&&!st.isSymbolicLink()&&fs.realpathSync.native(p)===p);
 }
 return new DatabaseSync(path,{timeout:2000,allowExtension:false});
}
export function journal(home){
 const db=privateDatabase(home,'project-journal.sqlite');
 db.exec('PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL;'+
   'CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, scope TEXT NOT NULL, rev INTEGER NOT NULL, phase TEXT NOT NULL, updated INTEGER NOT NULL, data TEXT NOT NULL);'+
   'CREATE TABLE IF NOT EXISTS versions(seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, scope TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL);'+
   'CREATE INDEX IF NOT EXISTS project_versions ON versions(scope,seq);'+
   'CREATE INDEX IF NOT EXISTS project_runs ON runs(scope,updated);'+
   'CREATE TABLE IF NOT EXISTS requirement_events(seq INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,scope TEXT NOT NULL,data TEXT NOT NULL);'+
   'CREATE INDEX IF NOT EXISTS requirement_scope ON requirement_events(scope,seq)');
 const scope=(pair,generation)=>{check(validId(pair)&&validId(generation));return pair+'/'+generation};
 const load=(id,pair)=>{
   check(validId(id)&&validId(pair));
   const row=db.prepare('SELECT * FROM runs WHERE id=?').get(id);
   if(!row)return;
   const v=JSON.parse(row.data);
   check(v.id===id&&v.pair===pair&&row.scope===scope(pair,v.generation)&&row.rev===v.rev&&v.phase===row.phase);
   return v;
 };
 const tx=fn=>{
   db.exec('BEGIN IMMEDIATE');
   try{const out=fn();db.exec('COMMIT');return out}catch(e){db.exec('ROLLBACK');throw e}
 };
 function save(v){
   const key=scope(v.pair,v.generation);
   check(validId(v.id)&&typeof v.phase==='string');
   const rev=(v.rev||0)+1,updated=Date.now();
   const data=JSON.stringify({...v,updated,rev});
   check(Buffer.byteLength(data)<32*1024*1024,'检查点过大');
   const update=v.rev?
     db.prepare('UPDATE runs SET rev=?,phase=?,updated=?,data=? WHERE id=? AND scope=? AND rev=?').run(rev,v.phase,updated,data,v.id,key,v.rev):
     db.prepare('INSERT OR IGNORE INTO runs VALUES(?,?,?,?,?,?)').run(v.id,key,rev,v.phase,updated,data);
   check(update.changes===1);
   Object.assign(v,{rev,updated});
 }
 function continueFrom(source,id,approve){
   check(validId(id)&&source.id!==id&&!['closed','published','publishing','replaced','blocked'].includes(source.phase));
   if(source.phase==='calling')check(approve,'上轮推理回执不明，需本人明确允许重做未确认步骤');
   const v={...source,id,rev:0,from:source.id,resumes:source.resumes+1,phase:source.phase==='calling'?source.returnTo:source.phase};
   if(v.wave?.slots.some(s=>s.state==='calling')){
     check(approve,'上轮推理回执不明，需本人明确允许重做未确认步骤');
     v.wave={...v.wave,slots:v.wave.slots.map(s=>s.state==='calling'?{...s,state:'ready'}:s)};
   }
   tx(()=>{save({...source,phase:'replaced',successor:id,edits:[],raw:''});save(v)});
   return v;
 }
 function publish(v,version){
   check(v.phase==='publishing'&&v.id===version.id&&v.generation===version.generation);
   const next={...v,phase:'published',edits:[],raw:''};
   tx(()=>{
     db.prepare("INSERT INTO versions(id,scope,state,data) VALUES(?,?,'active',?)").run(v.id,scope(v.pair,v.generation),JSON.stringify(version));
     save(next);
   });
   Object.assign(v,next);
 }
 function history(pair,generation,limit=20){
   const rows=db.prepare('SELECT state,data FROM versions WHERE scope=? ORDER BY seq DESC LIMIT ?').all(scope(pair,generation),limit);
   return rows.map(r=>({...JSON.parse(r.data),state:r.state}));
 }
 function board(pair,generation){
   const k=scope(pair,generation);
   const rows=db.prepare('SELECT data FROM requirement_events WHERE scope=? ORDER BY seq').all(k);
   if(!rows.length)return [];
   const links=db.prepare("SELECT id,json_extract(data,'$.requests') links FROM versions WHERE scope=? AND state='active' ORDER BY seq DESC").all(k);
   return materialize(rows.map(row=>JSON.parse(row.data)),links.filter(v=>v.links).map(v=>({id:v.id,requests:JSON.parse(v.links)})));
 }
 function registerBatch(pair,generation,id,text,at,proof){
   check(validId(id));
   const k=scope(pair,generation);
   return tx(()=>{
     const prior=db.prepare('SELECT scope,data FROM requirement_events WHERE id=?').get(id);
     if(prior){
       const e=JSON.parse(prior.data);
       check(prior.scope===k&&e.text===text);
       return e;
     }
     const rows=applyBatch(board(pair,generation),text);
     const event={id,text,rows,at,proof};
     db.prepare('INSERT INTO requirement_events(id,scope,data) VALUES(?,?,?)').run(id,k,JSON.stringify(event));
     return event;
   });
 }
 function memory(pair,generation,query){
   const versions=db.prepare("SELECT data FROM versions WHERE scope=? AND state='active' ORDER BY seq DESC").iterate(scope(pair,generation));
   const terms=[...new Set(query.toLowerCase().match(/[a-z][a-z0-9-]{2,}|[\p{Script=Han}]{2,5}/gu)||[])].slice(0,30);
   const score=v=>{
     const haystack=JSON.stringify([v.objective,v.architecture,v.acceptance,v.requests?.map(r=>r.id),v.changes.map(c=>c.name)]).toLowerCase();
     return terms.reduce((s,t)=>s+(haystack.includes(t)?1:0),0);
   };
   // 扫描历史时只保留最近三版和最相关的三版，避免多年项目的完整备份清单常驻内存。
   const recent=[],ranked=[];
   for(const row of versions){
     const v=JSON.parse(row.data);
     if(recent.length<3){recent.push(v);continue}
     const n=score(v);
     if(ranked.length===3&&ranked[2].score>=n)continue;
     ranked.push({v,score:n});ranked.sort((a,b)=>b.score-a.score);ranked.length=Math.min(3,ranked.length);
   }
   const selected=recent.concat(ranked.map(r=>r.v));
   return selected.map(v=>({version:v.id,objective:compact(v.objective,700),architecture:compact(v.architecture,800),
     acceptance:compact(v.acceptance,540),decisions:compact(v.decisions.join(' / '),1200),tests:v.tests,changed:v.changes.slice(0,40).map(c=>c.name)}));
 }
 function pending(pair,generation){
   return db.prepare("SELECT id,phase,updated FROM runs WHERE scope=? AND phase NOT IN ('closed','replaced','published') ORDER BY updated DESC LIMIT 10")
    .all(scope(pair,generation));
 }
 const rollback=(version,pair,state,from,id)=>{
   const key=scope(pair,version.generation);
   const update=db.prepare('UPDATE versions SET state=?,data=? WHERE scope=? AND id=? AND state=?').run(state,
    JSON.stringify({...version,rollbackId:id,rollbackAt:Date.now()}),key,version.id,from);
   check(update.changes===1);
 };
 const markRange=(versions,pair,state,from,id)=>tx(()=>{for(const v of versions)rollback(v,pair,state,from,id)});
 const restoring=(pair,generation)=>!!db.prepare("SELECT 1 FROM versions WHERE scope=? AND state='restoring'").get(scope(pair,generation));
 const publishing=(pair,generation)=>!!db.prepare("SELECT 1 FROM runs WHERE scope=? AND phase='publishing'").get(scope(pair,generation));
 const head=(pair,generation)=>db.prepare("SELECT id FROM versions WHERE scope=? AND state='active' ORDER BY seq DESC LIMIT 1").get(scope(pair,generation));
 return {load,save,continueFrom,publish,history,memory,pending,rollback,markRange,restoring,publishing,head,board,registerBatch,close:()=>db.close()};
}
// 工作台只在领取、执行或恢复期间持有此本地锁。版本中心不需要停止所有服务。
export function tryProjectLock(home){
 const db=privateDatabase(home,'project-access.sqlite');
 try{db.exec('PRAGMA busy_timeout=0;BEGIN EXCLUSIVE');return ()=>db.close()}
 catch(error){db.close();if(error.errcode===5)return null;throw error}
}
export async function restoreTo(home,alias,headId,target,confirm){
 check(validId(headId)&&(validId(target)||target==='initial')&&headId!==target);
 const unlock=tryProjectLock(home);
 check(unlock,'本机正在执行任务，稍后再试');
 let db,log;
 try{
   db=privateDatabase(home,'dispatch.sqlite');
   const grant=()=>JSON.parse(db.prepare("SELECT value FROM settings WHERE name='grant'").get()?.value||'null');
   const pair=grant()?.pairId;
   check(validId(pair),'请核对本机配对');
   const p=await indexProject(home,alias);
   log=journal(home);
   check(!log.publishing(pair,p.generation),'上次写回待核对，暂缓回退');
   const versions=log.history(pair,p.generation,-1).filter(v=>v.state!=='reverted');
   check(versions[0]?.id===headId&&versions.every(v=>v.state==='active'&&v.alias===alias&&v.generation===p.generation),'当前版本已变化或仍有待核对的写回');
   const count=target==='initial'?versions.length:versions.findIndex(v=>v.id===target);
   check(count>0,'请选择早于当前的有效版本');
   const selected=versions.slice(0,count),backupId=randomUUID();
   const changes=[...new Set(selected.flatMap(v=>v.changes.map(f=>f.name)))];
   const valid=()=>grant()?.pairId===pair;
   if(!await confirm({alias,headId,target,count,changes,backup:join(home,'project-backups',backupId)}))return;
   await p.verify();check(valid());
   log.markRange(selected,pair,'restoring','active',backupId);
   let out;
   try{out=await restoreChain(home,alias,selected,backupId,valid)}
   catch(e){
     if(!/回滚未完成/.test(e.message))log.markRange(selected,pair,'active','restoring',backupId);
     throw e;
   }
   log.markRange(selected,pair,'reverted','restoring',backupId);
   return {...out,count,headId,target};
 }finally{log?.close();db?.close();unlock()}
}
// 本人先退出托盘并核对完整版本号。这个入口没有接入任何远程命令。
export async function localRollback(home,alias,id,confirm){
 check(validId(id));
 const lock=privateDatabase(home,'worker.lock.sqlite');
 let log,db,unlock;
 try{
   lock.exec('BEGIN EXCLUSIVE');
   unlock=tryProjectLock(home);check(unlock);
   db=privateDatabase(home,'dispatch.sqlite');
   const g=JSON.parse(db.prepare("SELECT value FROM settings WHERE name='grant'").get().value);
   const p=await indexProject(home,alias);
   log=journal(home);
   const head=log.history(g.pairId,p.generation,300).find(v=>v.state!=='reverted');
   check(head&&head.id===id&&head.state==='active'&&head.alias===alias,'仅可回退当前项目最新有效版本');
   const restoreId=randomUUID();
   if(!await confirm({id,changes:head.changes.map(f=>f.name),backup:join(home,'project-backups',restoreId)}))return;
   await p.verify();
   log.rollback(head,g.pairId,'restoring','active',restoreId);
   let restored;
   try{restored=await restoreVersion(home,alias,head,restoreId)}
   catch(error){
     if(!/回滚未完成/.test(error.message))log.rollback(head,g.pairId,'active','restoring',restoreId);
     throw error;
   }
   log.rollback(head,g.pairId,'reverted','restoring',restoreId);
   return restored;
 }finally{log?.close();db?.close();unlock?.();lock.close()}
}

export async function inspectLocal(home,alias){
 const db=privateDatabase(home,'dispatch.sqlite');
 let log;
 try{
   const grant=JSON.parse(db.prepare("SELECT value FROM settings WHERE name='grant'").get()?.value||'null');
   check(grant?.pairId);
   const p=await indexProject(home,alias);
   log=journal(home);
   const versions=log.history(grant.pairId,p.generation,-1);
   const pending=log.pending(grant.pairId,p.generation).map(row=>{
     const v=log.load(row.id,grant.pairId);
     return {...row,done:v.done.length,total:v.plan?.steps.length,issue:v.issue||'',reason:v.failure?.reason,
       tests:v.failure?.failed?.slice(0,8)||[]};
   });
   return {files:p.names.length,versions,pending,publishing:log.publishing(grant.pairId,p.generation)};
 }finally{log?.close();db.close()}
}
