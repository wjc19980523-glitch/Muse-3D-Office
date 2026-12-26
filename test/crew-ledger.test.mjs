// 仅使用模拟身份、临时账本、伪造的 CLI 回包和本机临时成果。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {store,DAY} from '../worker/store.mjs';
import {buddyClient} from '../worker/buddy.mjs';
import {deliver,report} from '../worker/files.mjs';
import {inventory} from '../worker/resource-owner.mjs';

const now=Date.UTC(2031,3,30,15,59,59,999);
async function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'sj-crew-ledger-'));
  let db;
  t.after(()=>{db?.close();rmSync(root,{recursive:true,force:true,maxRetries:4})});
  const pairId=randomUUID();
  db=await store(root);
  function begin(target,at=now){
    const j=db.begin(randomUUID(),pairId,at);
    if(target){j.target=target;db.save(j)}
    return j;
  }
  async function reopen(old=false){
    db.close();db=undefined;
    if(old){
      const copy=new DatabaseSync(join(root,'dispatch.sqlite'));
      try{copy.exec('DROP TABLE crew_charges')}finally{copy.close()}
    }
    db=await store(root);
  }
  return {root,pairId,begin,reopen,get db(){return db}};
}

test('工作台升级保留旧计数、授权和历史，同单每个角色最多一次，旧接口不能绕过新计数',async t=>{
  const f=await fixture(t),grant={pairId:f.pairId,until:now+DAY};
  f.db.set('grant',grant);
  const old=f.begin();
  assert.ok(f.db.reserve(old,now));
  f.db.remember(old,{answer:'模拟历史'});
  await f.reopen(true);
  const j=f.begin('teamplus');
  const original=structuredClone(j);
  assert.equal(f.db.reserve(j,now),false);
  for(const forged of [{target:'gpt'},{pairId:randomUUID()},{status:'started'},{id:randomUUID()}])
    assert.equal(f.db.reserveStage({...j,...forged},now,'gpt'),false);
  for(const who of ['workbuddy','team','constructor',null])
    assert.equal(f.db.reserveStage(j,now,who),false);
  for(const who of ['gpt','gemini','codex']){
    assert.equal(f.db.reserveStage(j,now,who),true);
    assert.equal(f.db.reserveStage(j,now,who),false);
  }
  assert.deepEqual(j,original);assert.deepEqual(f.db.job(j.id),original);
  await f.reopen();
  assert.equal(f.db.reserveStage(j,now+1,'gemini'),false);
  assert.equal(f.db.reserveBuddy(j,now,'test','mock'),false);
  assert.equal(f.db.reserveBuddy(j,now,'enabled','mock'),true);
  assert.equal(f.db.reserveBuddy(original,now,'enabled','mock'),false);
  assert.equal(f.db.count(now),3);assert.equal(f.db.countGemini(now),1);assert.equal(f.db.countBuddy(now),1);
  assert.deepEqual(f.db.get('grant'),grant);
  assert.deepEqual(f.db.read(old.id,f.pairId,now),{answer:'模拟历史'});
  assert.deepEqual(f.db.job(old.id),old);
});

test('角色、目标与落库状态必须一致，禁止用已结束任务预留',async t=>{
  const {db,begin}=await fixture(t);
  for(const [target,roles] of [[undefined,[]],['workbuddy',[]],['team',['gpt','codex']],['gemini',['gemini']],['gpt',['gpt']]]){
    const j=begin(target);
    for(const role of ['gpt','gemini','codex'])assert.equal(db.reserveStage(j,now,role),roles.includes(role));
  }
  const j=begin('teamplus');
  db.save({...j,status:'done'});
  assert.equal(db.reserveStage(j,now,'codex'),false);
  assert.equal(db.reserveBuddy(j,now,'enabled','mock'),false);
});

test('超过 20 次共享和两个 5 次独立统计后可继续预留，防重仍生效，按北京时间换日',async t=>{
  const {db,begin}=await fixture(t);
  for(let n=0;n<18;n++)assert.ok(db.reserve(begin(),now));
  const j=begin('team');
  assert.ok(db.reserveStage(j,now,'gpt'));assert.ok(db.reserveStage(j,now,'codex'));
  for(let n=0;n<5;n++){
    assert.ok(db.reserveStage(begin('gemini'),now,'gemini'));
    assert.ok(db.reserveBuddy(begin('workbuddy'),now,'enabled','mock'));
  }
  const counts=when=>[db.count(when),db.countGemini(when),db.countBuddy(when)];
  assert.deepEqual(counts(now),[20,5,5]);
  const solo=begin(),copy={...solo};
  assert.ok(db.reserve(solo,now));
  assert.equal(db.reserve(copy,now),false);
  assert.ok(db.reserveStage(begin('gpt'),now,'gpt'));
  const late=begin('teamplus'),snapshot={...late};
  for(const who of ['gpt','gemini','codex']){
    assert.ok(db.reserveStage(late,now,who));
    assert.equal(db.reserveStage(snapshot,now,who),false);
  }
  assert.ok(db.reserveBuddy(late,now,'enabled','mock'));
  assert.equal(db.reserveBuddy(snapshot,now,'enabled','mock'),false);
  assert.deepEqual(counts(now),[24,6,6]);
  const next=begin('teamplus',now+1);
  for(const who of ['gpt','gemini','codex'])assert.ok(db.reserveStage(next,now+1,who));
  assert.ok(db.reserveBuddy(next,now+1,'enabled','mock'));
  assert.deepEqual(counts(now),[24,6,6]);assert.deepEqual(counts(now+1),[2,1,1]);
});

test('撤销清除 Gemini 授权，跨日计数保留满 32 天，按各步日期清理',async t=>{
  const {db,begin,pairId}=await fixture(t),j=begin('teamplus');
  db.set('grant',{pairId});db.set('geminiGrant',{pairId,account:'mock'});
  assert.ok(db.reserveStage(j,now,'gpt'));
  assert.ok(db.reserveStage(j,now+1,'gemini'));
  db.forget();
  assert.equal(db.get('grant'),null);assert.equal(db.get('geminiGrant'),null);
  db.clean(now+32*DAY);
  assert.equal(db.count(now),1);
  db.clean(now+32*DAY+1);
  assert.equal(db.count(now),0);assert.equal(db.countGemini(now+1),1);
  db.clean(now+33*DAY+1);assert.equal(db.countGemini(now+1),0);
});

async function mockBuddy(t){
  const {root,db,begin,pairId}=await fixture(t);
  const dir=join(root,'WorkBuddy资料');
  mkdirSync(dir);writeFileSync(join(dir,'读取会导致拒绝.bin'),'私有文件');
  const seen={route:'cli',mode:'enabled',api:0,auth:0,prompts:[]};
  const auth=async()=>({
    configState:()=>seen.route,
    credentials:async()=>{
      seen.auth++;
      return {kind:seen.route==='cli'?'cli':'oauth',accountKey:'fixture',mode:seen.mode};
    }
  });
  const client=buddyClient(root,db,{now:()=>now,auth,api:()=>{seen.api++;throw Error('禁止调用')},
    cli:async({payload,authorize})=>{
      assert.equal(await authorize(),true);
      seen.prompts.push(JSON.parse(payload.split('\n').at(-1)));
      const proof=payload.match(/SJ-[A-Z0-9]{12}/)[0];
      return proof+'\n模拟交付\nEND-'+proof;
    }});
  const signal=new AbortController().signal;
  const inputs=[{name:'原始需求.txt',content:'整理纪要'},{name:'前稿.md',content:'展示进度'}];
  const run=(j,changes={})=>client.run({j,grant:{pairId},signal,request:{target:j.target,text:'完成本次精简'},
    prior:[{question:'其他问题',answer:'此前私有内容',files:[]}],stageInputs:inputs,
    authorize:async()=>true,activity:()=>{},...changes});
  return {seen,db,begin,inputs,run,status:()=>client.status(pairId,signal,true)};
}

test('自动与四人协作只传当次需求及前稿，不读取专用资料目录，也不附加历史',async t=>{
  const f=await mockBuddy(t);
  for(const target of ['team','teamplus']){
    assert.equal(await f.status(),'ready');
    const j=f.begin(target);
    assert.equal((await f.run(j)).answer.text,'模拟交付');
    assert.deepEqual(f.seen.prompts.at(-1),{text:'完成本次精简',history:[],inputs:f.inputs});
    assert.ok((await f.run(j)).error);
  }
  assert.equal(f.seen.prompts.length,2);assert.equal(f.db.countBuddy(now),2);
  assert.equal(f.seen.api,0);
});

test('协作拒绝 OAuth、模拟验收、缺失或非法的交接资料、授权变化，不发出请求',async t=>{
  const f=await mockBuddy(t),j=f.begin('team');
  f.seen.route='configured';
  assert.notEqual(await f.status(),'ready');
  assert.ok((await f.run(j)).error);assert.equal(f.seen.auth,0);
  f.seen.route='cli';f.seen.mode='test';
  assert.notEqual(await f.status(),'ready');assert.ok((await f.run(j)).error);
  f.seen.mode='enabled';
  for(const stageInputs of [null,undefined,[],[{name:'../x.txt',content:'模拟'}],[{name:'x.txt',content:'a'.repeat(49152)}]])
    assert.ok((await f.run(j,{stageInputs})).error);
  assert.ok((await f.run(j,{authorize:async()=>{f.seen.route='configured';return true}})).error);
  assert.equal(f.seen.api,0);assert.equal(f.seen.prompts.length,0);assert.equal(f.db.countBuddy(now),0);
});

test('本机交付、报告和资源清单使用统一员工名称，文件保持 UTF-8 BOM',async t=>{
  const {root,begin,db}=await fixture(t);
  mkdirSync(join(root,'成果'));
  const labels=new Map();
  for(const [target,name] of [[undefined,'Codex'],['workbuddy','WorkBuddy'],['gpt','GPT'],['gemini','Gemini'],['team','自动协作'],['teamplus','四人协作']]){
    const j=begin(target);labels.set(j.id,name);
    if(target==='teamplus')j.steps=['gpt','gemini','codex','workbuddy'].map(employee=>({employee,startedAt:now,endedAt:now+1}));
    j.status='done';db.save(j);
    deliver(root,j,'问题',{text:'答复',files:[]});
    const body=readFileSync(join(root,'成果',j.id,'任务与答复.txt'),'utf8');
    assert.ok(body.startsWith('\uFEFF任务号 '+j.id+'\r\n')&&body.includes('━━━━ '+name+' 答复 ━━━━'));
  }
  report(root,db,'模拟');
  const log=readFileSync(join(root,'工作台记录.txt'),'utf8');
  assert.ok(log.startsWith('\uFEFF')&&log.includes('Gemini 今日预留')&&log.includes('GPT 与 Codex 共享'));
  const data=inventory(root,new Map(db.recent().map(j=>[j.id,{time:j.at,target:j.target}])));
  assert.equal(data.rows.length,6);
  for(const row of data.rows){
    assert.equal(row.employee,labels.get(row.id));
    const line=log.split('\r\n').find(s=>s.includes('  '+row.id+'  '));
    assert.ok(line.endsWith('  '+row.employee));
    if(row.employee==='四人协作')assert.ok(line.includes('  已完成  4  '));
  }
  assert.deepEqual(Object.keys(data.totals).sort(),['backupBytes','backupFiles','bytes','files']);
  const ps=readFileSync(new URL('../tools/resources.ps1',import.meta.url),'utf8');
  assert.ok(ps.startsWith('\uFEFF')&&!/(?<!\r)\n/.test(ps));
});
