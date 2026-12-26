import {DatabaseSync} from 'node:sqlite';
import {randomBytes,webcrypto} from 'node:crypto';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {smartRoutes} from '../relay/public/secure.mjs';
import {unlinkBuddy} from './buddy-auth.mjs';

export const DAY=86400000;
export const dateCN=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);
export const timeCN=ms=>new Date(ms+8*3600000).toISOString().slice(0,19).replace('T',' ');
// 只接收已核对过身份的窗口快照。毫秒时间戳，严禁保存整个服务端响应。
export function quotaSnapshot(data){
 const at=data?.at;
 const stamp=n=>Number.isSafeInteger(n)&&n>0&&n<8640000000000000;
 if(!stamp(at)||!Array.isArray(data.windows)||!data.windows.length||data.windows.length>2)return null;
 const windows=[];
 for(const row of data.windows){
   const {minutes,usedPercent,resetsAt}=row??{};
   if(!Number.isFinite(usedPercent)||usedPercent<0||usedPercent>100||!stamp(resetsAt)||resetsAt<=at)return null;
   windows.push({minutes:Number.isSafeInteger(minutes)&&minutes>0&&minutes<=525600?minutes:null,usedPercent,resetsAt});
 }
 return {at,windows};
}
const labels=new Map([['codex','Codex'],['workbuddy','WorkBuddy'],['gpt','GPT'],['gemini','Gemini'],['team','自动协作'],['teamplus','四人协作']]);
export const employeeLabel=target=>smartRoutes.has(target)?'智能调度':labels.get(target??'codex')??'较早任务';
const stages=new Map([...smartRoutes,['gpt',['gpt']],['gemini',['gemini']],['team',['gpt','codex']],['teamplus',['gpt','gemini','codex']]]);
export async function store(root){
 const lock=new DatabaseSync(join(root,'worker.lock.sqlite'));
 try{lock.exec('BEGIN EXCLUSIVE')}catch{lock.close();throw Error('已有接单窗口正在运行')}
 let db;
 try{
  db=new DatabaseSync(join(root,'dispatch.sqlite'));
  db.exec(`PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, pair TEXT NOT NULL, time INTEGER NOT NULL, day TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS byday ON jobs(day);
    CREATE TABLE IF NOT EXISTS crew_charges (
      id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('gpt','codex','gemini')),
      day TEXT NOT NULL, PRIMARY KEY(id,role));
    CREATE INDEX IF NOT EXISTS crew_byday ON crew_charges(day,role);
    CREATE TABLE IF NOT EXISTS revision_charges (
      id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('gpt','gemini')),
      day TEXT NOT NULL, PRIMARY KEY(id,role));
    CREATE INDEX IF NOT EXISTS revision_byday ON revision_charges(day,role);
    CREATE TABLE IF NOT EXISTS project_charges (
      id TEXT NOT NULL, seq INTEGER NOT NULL, day TEXT NOT NULL, receipt TEXT,
      PRIMARY KEY(id,seq));
    CREATE INDEX IF NOT EXISTS project_byday ON project_charges(day);
    CREATE TABLE IF NOT EXISTS history (id TEXT PRIMARY KEY, pair TEXT NOT NULL, time INTEGER NOT NULL, data TEXT NOT NULL);`);
  function get(name){const row=db.prepare('SELECT value FROM settings WHERE name=?').get(name);return row?JSON.parse(row.value):null}
  function set(name,val){db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(name,JSON.stringify(val))}
  const ec={name:'ECDH',namedCurve:'P-256'};
  if(!get('key')){
    if(get('grant')||db.prepare('SELECT 1 FROM jobs LIMIT 1').get()||existsSync(join(root,'registered')))throw Error('原身份不可用');
    const k=await webcrypto.subtle.generateKey(ec,true,['deriveBits']);
    const publicKey=Buffer.from(await webcrypto.subtle.exportKey('raw',k.publicKey)).toString('base64url');
    const privateData=Buffer.from(await webcrypto.subtle.exportKey('pkcs8',k.privateKey)).toString('base64');
    set('key',{publicKey,privateData,salt:randomBytes(32).toString('base64')});
  }
  const k=get('key');
  const privateKey=await webcrypto.subtle.importKey('pkcs8',Buffer.from(k.privateData,'base64'),ec,false,['deriveBits']);
  function job(id){const row=db.prepare('SELECT payload FROM jobs WHERE id=?').get(id);return row?JSON.parse(row.payload):null}
  // 每一步按实际预留的北京时间归账。跨日继续执行或撤销配对都不移动已有记录。
  const sharedSQL=`(SELECT count(*) FROM jobs WHERE day=:day AND json_extract(payload,'$.reserved')=1)
     + (SELECT count(*) FROM project_charges WHERE day=:day)
     + (SELECT count(*) FROM crew_charges WHERE day=:day AND role IN ('gpt','codex'))
     + (SELECT count(*) FROM revision_charges WHERE day=:day AND role='gpt')`;
  const geminiSQL="(SELECT count(*) FROM crew_charges WHERE day=:day AND role='gemini')"+
     " + (SELECT count(*) FROM revision_charges WHERE day=:day AND role='gemini')";
  const count=now=>db.prepare('SELECT '+sharedSQL+' n').get({day:dateCN(now)}).n;
  const countGemini=now=>db.prepare('SELECT '+geminiSQL+' n').get({day:dateCN(now)}).n;
  function reserveStage(j,now,employee){
    if(j?.status!=='checking'||typeof j.id!=='string'||typeof j.pairId!=='string'||!Number.isSafeInteger(now)||
       !['gpt','gemini','codex'].includes(employee)||!stages.get(j.target)?.includes(employee)||j.reserved||j.buddyReserved)return false;
    // 按北京时间记录执行次数，接单只核对原单、配对、目标和重复步骤。
    return db.prepare(`INSERT INTO crew_charges(id,role,day)
      SELECT id,:role,:day FROM jobs WHERE id=:id AND pair=:pair
        AND json_extract(payload,'$.status')='checking' AND json_extract(payload,'$.target')=:target
        AND NOT COALESCE(json_extract(payload,'$.reserved'),0)
        AND NOT COALESCE(json_extract(payload,'$.buddyReserved'),0)
      ON CONFLICT(id,role) DO NOTHING`).run({id:j.id,pair:j.pairId,target:j.target,role:employee,
        day:dateCN(now)}).changes===1;
  }
  // 只有已经登记并完成首轮的配对协作能预留第二轮。每单各岗位最多一条，换日也不能重跑。
  function reserveRevision(j,now,employee){
    const route=stages.get(j?.target),gemini=employee==='gemini';
    if(!Number.isSafeInteger(now)||j?.status!=='checking'||j.reserved||j.buddyReserved||
       route?.[0]!=='gpt'||route[1]!=='gemini'||!['gpt','gemini'].includes(employee))return false;
    return db.prepare(`INSERT INTO revision_charges(id,role,day)
      SELECT id,:role,:day FROM jobs WHERE id=:id AND pair=:pair
        AND json_extract(payload,'$.status')='checking' AND json_extract(payload,'$.target')=:target
        AND NOT COALESCE(json_extract(payload,'$.reserved'),0)
        AND NOT COALESCE(json_extract(payload,'$.buddyReserved'),0)
        AND json_extract(payload,'$.revision.state')=:phase
        AND json_extract(payload,'$.revision.original[0].employee')='gpt'
        AND json_extract(payload,'$.revision.original[1].employee')='gemini'
        AND json_extract(payload,'$.revision.original[0].endedAt')>0
        AND json_extract(payload,'$.revision.original[1].endedAt')>0
        AND json_extract(payload,'$.steps[#-1].employee')=:role
        AND (SELECT count(*) FROM crew_charges WHERE id=:id AND role IN ('gpt','gemini'))=2
        AND NOT EXISTS (SELECT 1 FROM crew_charges WHERE id=:id AND role='codex')
        AND (SELECT count(*) FROM revision_charges WHERE id=:id AND role='gpt')=:revised
      ON CONFLICT(id,role) DO NOTHING`).run({id:j.id,pair:j.pairId,target:j.target,role:employee,
        day:dateCN(now),phase:gemini?'rechecking':'revising',revised:Number(gemini)}).changes===1;
  }
  // WorkBuddy 单人和协作末步沿用同一独立计数。
  const buddySQL="(SELECT count(*) FROM jobs WHERE day=:day AND json_extract(payload,'$.buddyReserved')=1)";
  const testedSQL="EXISTS(SELECT 1 FROM jobs WHERE pair=:pair AND json_extract(payload,'$.buddyTest')=1)";
  const countBuddy=now=>db.prepare("SELECT "+buddySQL+" n").get({day:dateCN(now)}).n;
  const tested=pair=>!!db.prepare("SELECT "+testedSQL+" n").get({pair}).n;
  // 预留日期可能与接单日不同，尤其是跨午夜的协作。不能从最近 100 单或候选步骤推算计数。
  function usageEntries(pair,from,to){
    const rows=db.prepare("WITH ledger(id,role,day,revision) AS ("+
      " SELECT id,role,day,0 FROM crew_charges WHERE day BETWEEN :from AND :to"+
      " UNION ALL SELECT id,role,day,1 FROM revision_charges WHERE day BETWEEN :from AND :to"+
      " UNION ALL SELECT id,'codex',day,0 FROM jobs WHERE pair=:pair AND day BETWEEN :from AND :to AND json_extract(payload,'$.reserved')=1"+
      " UNION ALL SELECT id,'workbuddy',day,0 FROM jobs WHERE pair=:pair AND day BETWEEN :from AND :to AND json_extract(payload,'$.buddyReserved')=1"+
      ") SELECT l.role,l.day,l.revision,json_remove(j.payload,'$.outbox','$.pathUpdate','$.paths','$.buddyAccount','$.revision.reason','$.revision.secondReason') AS data"+
      " FROM ledger l JOIN jobs j ON j.id=l.id WHERE j.pair=:pair").all({pair,from,to});
    const project=db.prepare("SELECT c.day,c.id,c.receipt FROM project_charges c JOIN jobs j ON j.id=c.id WHERE j.pair=? AND c.day BETWEEN ? AND ?").all(pair,from,to);
    const details=project.map(c=>{
      const step=c.receipt?JSON.parse(c.receipt):{};
      const employee=step.employee==='gpt'?'gpt':'codex';
      return {employee,day:c.day,job:{id:c.id,pairId:pair,steps:[{...step,employee}]}};
    });
    return details.concat(rows.map(r=>{
      const job=JSON.parse(r.data);
      // 计数按各自实际的启动与结束信息分摊，不能把终稿消耗算两次。
      if(!r.revision&&job.revision?.original&&['gpt','gemini'].includes(r.role))job.steps=job.revision.original;
      delete job.revision;
      return {employee:r.role,day:r.day,job};
    }));
  }
  function observation(pair,group){
    if(!pair||!['gemini','shared'].includes(group))return null;
    const row=get('quota-'+group);
    return row?.pair===pair?quotaSnapshot(row):null;
  }
  function observeQuota(pair,group,data){
    const snap=quotaSnapshot(data);
    if(!snap||!['gemini','shared'].includes(group)||!pair||get('grant')?.pairId!==pair)return;
    if((observation(pair,group)?.at??0)<=snap.at)set('quota-'+group,{pair,...snap});
  }
  function reserveBuddy(j,now,mode,account){
    const team=j.target==='team'||j.target==='teamplus'||smartRoutes.get(j.target)?.includes('workbuddy');
    if(j.status!=='checking'||j.buddyReserved||j.reserved||!account||
       !(team?mode==='enabled':j.target==='workbuddy'&&['test','enabled'].includes(mode)))return false;
    const next={...j,buddyReserved:true,buddyTest:mode==='test',buddyAccount:account,status:'reserved',reservedAt:now};
    if(db.prepare(`UPDATE jobs SET day=:day,payload=:payload WHERE id=:id AND pair=:pair AND json_extract(payload,'$.status')='checking'
       AND json_extract(payload,'$.target')=:target AND NOT COALESCE(json_extract(payload,'$.buddyReserved'),0)
       AND (:mode!='test' OR NOT ${testedSQL})`)
       .run({day:dateCN(now),payload:JSON.stringify(next),id:j.id,pair:j.pairId,target:j.target,mode}).changes!==1)return false;
    Object.assign(j,next);return true;
  }
  const save=j=>{if(db.prepare('UPDATE jobs SET payload=? WHERE id=? AND pair=?').run(JSON.stringify(j),j.id,j.pairId).changes!==1)throw Error('记录冲突')};
  function begin(id,pairId,now){
    const j={id,pairId,at:now,reserved:false,status:'checking'};
    return db.prepare('INSERT OR IGNORE INTO jobs VALUES(?,?,?,?,?)').run(id,pairId,now,dateCN(now),JSON.stringify(j)).changes===1?j:null;
  }
  function reserve(j,now){
    if(j.target!=null||j.reserved||j.status!=='checking')return false;
    const next={...j,reserved:true,status:'reserved',reservedAt:now};
    if(db.prepare(`UPDATE jobs SET day=:day,payload=:payload WHERE id=:id AND pair=:pair AND json_extract(payload,'$.status')='checking'
       AND json_extract(payload,'$.target') IS NULL AND NOT COALESCE(json_extract(payload,'$.reserved'),0) AND NOT COALESCE(json_extract(payload,'$.buddyReserved'),0)`)
       .run({day:dateCN(now),payload:JSON.stringify(next),id:j.id,pair:j.pairId}).changes!==1)return false;
    Object.assign(j,next);return true;
  }
  function reserveProject(j,seq,now){
    if(!Number.isSafeInteger(seq)||seq<1||!Number.isSafeInteger(now)||!j.continuous||!j.project||j.target||j.reserved||j.buddyReserved)return false;
    return db.prepare(`INSERT OR IGNORE INTO project_charges(id,seq,day)
     SELECT id,:seq,:day FROM jobs WHERE id=:id AND pair=:pair AND json_extract(payload,'$.continuous')=1
      AND json_extract(payload,'$.status') IN ('checking','started') AND json_extract(payload,'$.target') IS NULL
      AND json_extract(payload,'$.project')=:project AND json_extract(payload,'$.reserved')=0`)
     .run({id:j.id,pair:j.pairId,project:j.project,seq,day:dateCN(now)}).changes===1;
  }
  function projectReceipt(j,seq,record){
    const result=db.prepare("UPDATE project_charges SET receipt=? WHERE id=? AND seq=? AND EXISTS(SELECT 1 FROM jobs WHERE id=? AND pair=?)")
      .run(JSON.stringify(record),j.id,seq,j.id,j.pairId);
    if(result.changes!==1)throw Error('开发步骤预留异常');
  }
  function remember(j,data){db.prepare('INSERT INTO history VALUES(?,?,?,?)').run(j.id,j.pairId,j.at,JSON.stringify(data))}
  function read(id,pairId,now){
    const row=db.prepare('SELECT data FROM history WHERE id=? AND pair=? AND time>?').get(id,pairId,now-DAY);
    return row?JSON.parse(row.data):null;
  }
  function clean(now){
    db.prepare("DELETE FROM project_charges WHERE day<?").run(dateCN(now-32*DAY));
    db.prepare("UPDATE jobs SET payload=json_remove(payload,'$.projectProgress','$.projectBox') WHERE time<=? AND json_extract(payload,'$.continuous')=1 AND (json_extract(payload,'$.projectProgress') IS NOT NULL OR json_extract(payload,'$.projectBox') IS NOT NULL)").run(now-DAY);
    db.prepare("DELETE FROM crew_charges WHERE day<?").run(dateCN(now-32*DAY));
    db.prepare("DELETE FROM revision_charges WHERE day<?").run(dateCN(now-32*DAY));
    db.prepare("DELETE FROM history WHERE time<=?").run(now-DAY);
    db.prepare("DELETE FROM jobs WHERE time<=?").run(now-32*DAY);
    db.prepare("UPDATE jobs SET payload=json_remove(payload,'$.revision.reason','$.revision.secondReason') WHERE time<=? AND json_extract(payload,'$.revision.reason') IS NOT NULL").run(now-DAY);
    db.prepare("UPDATE jobs SET payload=json_remove(payload,'$.outbox','$.pathUpdate') WHERE time<=? AND (json_extract(payload,'$.outbox') IS NOT NULL OR json_extract(payload,'$.pathUpdate') IS NOT NULL)").run(now-DAY);
  }
  function forget(){
    db.exec("DELETE FROM settings WHERE name IN ('grant','geminiGrant','quota-shared','quota-gemini')");
    db.exec("UPDATE jobs SET payload=json_remove(payload,'$.revision.reason','$.revision.secondReason') WHERE json_extract(payload,'$.revision.reason') IS NOT NULL");
    try{unlinkBuddy(root)}catch{} // 旧授权仍与已撤销的配对号绑定，不能转到新配对。
    db.exec("DELETE FROM history; UPDATE jobs SET payload=json_remove(payload,'$.outbox','$.pathUpdate') WHERE json_extract(payload,'$.outbox') IS NOT NULL OR json_extract(payload,'$.pathUpdate') IS NOT NULL");
  }
  const recent=()=>db.prepare('SELECT payload FROM jobs ORDER BY time DESC LIMIT 100').all().map(r=>JSON.parse(r.payload));
  return {privateKey,publicKey:k.publicKey,salt:Buffer.from(k.salt,'base64'),get,set,save,begin,reserve,reserveStage,countGemini,countBuddy,tested,reserveBuddy,job,remember,read,clean,forget,recent,count,
    usageEntries,observeQuota,observation,reserveRevision,reserveProject,projectReceipt,
    close(){db.close();lock.close()}};
 }catch(err){db?.close();lock.close();throw err}
}
export function getPublicKey(root){
 const db=new DatabaseSync(join(root,'dispatch.sqlite'),{readOnly:true});
 try{return JSON.parse(db.prepare("SELECT value FROM settings WHERE name='key'").get().value).publicKey}finally{db.close()}
}
