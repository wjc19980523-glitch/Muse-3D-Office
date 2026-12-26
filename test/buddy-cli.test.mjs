// 仅合成授权与 CLI。复用双端密封、工作台账本和本机成果发布，不启动外部程序。
import {test,mock} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import child from 'node:child_process';
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join,sep} from 'node:path';
import {setImmediate as turn} from 'node:timers/promises';
import {createStore} from '../relay/round.mjs';
import {makeKeys,connect} from '../relay/public/secure.mjs';

const substitute='data:text/javascript,'+encodeURIComponent(
  'export const home=".",conf=[],statusConf=[],model="mock",version="test";'+
  'export const run=()=>{throw Error("禁止调用 Codex")},inspect=run,isolation=run;'
);
const processURL=new URL('../worker/process.mjs',import.meta.url).href;
const hook=registerHooks({
  resolve(spec,ctx,next){
    const actual=next(spec,ctx);
    return actual.url===processURL?{url:substitute,shortCircuit:true}:actual;
  }
});
let buddyClient,trialText,trialFiles,runner,store,verifiedDelivery;
try{
  ({buddyClient,trialText,trialFiles}=await import('../worker/buddy.mjs'));
  ({runner}=await import('../worker/dispatch.mjs'));
  ({store}=await import('../worker/store.mjs'));
  ({verifiedDelivery}=await import('../worker/buddy-auth.mjs'));
}finally{hook.deregister()}

const account='a'.repeat(64),other='b'.repeat(64);
const correct='棉布 102 卷\n麻布 45 卷\n合计 147 卷';
const marked=(proof,body)=>proof+'\n'+body+'\nEND-'+proof;
const buddy='workbuddy';

async function fixture(t){
  const root=fs.mkdtempSync(join(tmpdir(),'数茧模拟CLI-'));
  let db,relay,flow,client,session,time=Date.UTC(2026,11,28,1);
  const now=()=>time,blocked=[],spies=[];
  const trap=kind=>()=>{blocked.push(kind);throw Error('禁止外部调用')};
  t.after(()=>{
    for(const spy of spies.reverse())spy.mock.restore();
    syncBuiltinESMExports();
    db?.close();relay?.close();
    fs.rmSync(root,{recursive:true,force:true,maxRetries:4});
    assert.deepEqual(blocked,[],'不得使用网络、外部进程、旧接口或 Codex');
  });
  for(const method of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']){
    spies.push(mock.method(child,method,trap(method)));
  }
  spies.push(mock.method(globalThis,'fetch',trap('fetch')));
  syncBuiltinESMExports();
  for(const name of ['资料','WorkBuddy资料','成果'])fs.mkdirSync(join(root,name));
  fs.writeFileSync(join(root,'资料','隔离.txt'),'CODEX_PRIVATE_FIXTURE');
  fs.writeFileSync(join(root,'WorkBuddy资料','记录.md'),'BUDDY_PRIVATE_FIXTURE');
  const grant={pairId:randomUUID(),until:time+10*86400000};
  const keys=await makeKeys();grant.clientKey=keys.publicKey;
  const seen={config:'cli',kind:'cli',mode:'test',accountKey:account,login:true,accepting:true,calls:[],auth:[],finish:[],events:[],
    response:proof=>marked(proof,correct)};
  const auth=async()=>({
    configState:(dir,id)=>dir===root&&id===grant.pairId?seen.config:'setup',
    credentials:async(dir,id,signal)=>{
      seen.auth.push({dir,id,signal});
      if(!seen.login||seen.config!=='cli'||signal.aborted||dir!==root||id!==grant.pairId)return null;
      return {kind:seen.kind,accountKey:seen.accountKey,mode:seen.mode};
    }
  });
  const cli=async args=>{
    seen.calls.push(args);
    seen.enterCLI?.();
    const proof=args.payload.match(/SJ-[0-9A-Z]{12}/)?.[0];
    if(!proof||args.signal.aborted||!await args.authorize())throw Error('模拟发送前检查失败');
    return seen.response(proof);
  };
  const send=(op,fields={})=>{
    if(op==='poll'&&seen.beforePoll)seen.beforePoll();
    const request={workerKey:db.publicKey,...fields};
    if(op==='poll')request.workbuddy=seen.mode==='test'?'test':'ready';
    const reply=relay.worker(op,request);
    if(op==='finish'){
      seen.finish.push({...fields});
      if(seen.loseReceipt){seen.loseReceipt=false;throw Error('模拟回包丢失')}
    }
    return reply;
  };
  function visit(op='state',body={}){
    const next=randomUUID(),r=relay.browser(op,body,session,next);
    if(r.renew)session=next;
    return r.state;
  }
  async function restart(){
    db?.close();db=await store(root);
    client=buddyClient(root,db,{auth,cli,now,api:trap('API'),wait:trap('poll')});
    flow=runner({root,db,buddy:client,now,send,accepting:()=>seen.accepting,
      measure:trap('Codex 预检'),infer:trap('Codex 执行'),activity:(...values)=>seen.events.push(values)});
  }
  relay=createStore(':memory:',now);
  await restart();
  send('poll',{ready:true});
  const browser=await connect(keys.privateKey,visit().workerKey,grant.clientKey,grant.pairId);
  visit('pair',{pairId:grant.pairId,clientKey:grant.clientKey});
  send('approve',{pairId:grant.pairId,clientKey:grant.clientKey});
  assert.equal(visit().phase,'paired');
  async function prepare(text=trialText,{parent='',outer=buddy,inner=outer}={}){
    send('poll',{ready:true});
    const id=randomUUID();
    const request={text,parent,at:now(),...(inner?{target:inner}:{})};
    const box=await browser.seal('request',id,request);
    const packet={pairId:grant.pairId,id,box,...(outer?{target:outer}:{})};
    visit('submit',packet);visit('submit',packet);
    const {claim}=send('claim',{pairId:grant.pairId});
    assert.equal(claim.id,id);
    return {id,packet,claim};
  }
  async function result(id){
    const detail=visit('read',{id}).detail;
    const r=await browser.open('result',id,detail.result);
    const j=db.job(id);
    assert.equal(j.status,detail.status);assert.equal(db.count(now()),0);
    assert.equal(JSON.stringify(r).includes(account),false);
    return {detail,j,r};
  }
  async function run(...args){
    const task=await prepare(...args),signal=new AbortController().signal;
    await Promise.all([flow.execute(task.claim,grant,signal),flow.execute(task.claim,grant,signal)]);
    assert.equal(send('claim',{pairId:grant.pairId}).claim,undefined);
    return {...task,...await result(task.id)};
  }
  async function status(){
    const signal=new AbortController().signal;
    await client.status(grant.pairId,signal);
    await turn();
    return client.status(grant.pairId,signal);
  }
  return {root,grant,seen,visit,send,now,prepare,run,restart,result,status,
    get db(){return db},get client(){return client},get flow(){return flow},advance:ms=>{time+=ms}};
}

test('WorkBuddy CLI　已核实的同配对刷新状态不闪断，撤销后立即停止',async t=>{
  const f=await fixture(t);
  assert.equal(await f.status(),'test');
  f.advance(31000);
  assert.equal(await f.client.status(f.grant.pairId,new AbortController().signal),'test');
  f.seen.config='setup';
  assert.equal(await f.status(),'setup');
  assert.equal(f.seen.calls.length,0);
});

test('WorkBuddy CLI　模拟验收只用两份内置数据，单发、落盘、回执和重启防重',async t=>{
  const f=await fixture(t);
  assert.equal(await f.status(),'test');
  // 即使内容最后没进入提示，试读两个真实资料入口也会被发现。
  const attempts=[],guards=[];
  const guarded=['资料','WorkBuddy资料'].map(name=>join(f.root,name));
  let out;
  try{
    for(const method of ['existsSync','lstatSync','readdirSync','openSync','readFileSync']){
      const original=fs[method];
      guards.push(mock.method(fs,method,(path,...args)=>{
        if(typeof path==='string'&&guarded.some(dir=>path===dir||path.startsWith(dir+sep)))attempts.push(method);
        return original(path,...args);
      }));
    }
    syncBuiltinESMExports();
    out=await f.run();
  }finally{for(const guard of guards)guard.mock.restore();syncBuiltinESMExports()}
  assert.deepEqual(attempts,[]);
  const {j,r,detail,packet,claim}=out;
  assert.equal(j.status,'done');assert.equal(detail.target,buddy);
  assert.equal(j.buddyTest,true);assert.equal(j.buddyAccount,account);
  assert.equal(j.buddyEngine,'WorkBuddy Code');
  assert.equal(verifiedDelivery(f.root,f.grant.pairId,account),true);
  assert.equal(verifiedDelivery(f.root,f.grant.pairId,other),false);
  assert.equal(verifiedDelivery(f.root,randomUUID(),account),false);
  assert.equal(f.seen.calls.length,1);assert.equal(f.db.countBuddy(f.now()),1);
  const call=f.seen.calls[0];
  assert.equal(call.accountKey,account);assert.ok(call.signal instanceof AbortSignal);
  assert.equal(typeof call.authorize,'function');assert.ok(!Object.hasOwn(call,'token'));
  assert.ok(!call.payload.includes(f.root)&&!call.payload.includes(account));
  assert.doesNotMatch(call.payload,/PRIVATE_FIXTURE/);
  const input=JSON.parse(call.payload.split('\n').at(-1));
  assert.deepEqual(input.inputs,trialFiles());assert.deepEqual(input.history,[]);
  assert.match(j.proof,/^SJ-[0-9A-Z]{12}$/);assert.equal(r.proof,j.proof);assert.equal(r.text,correct);
  assert.deepEqual(r.files,[join(f.root,'成果',j.id,'文件','WorkBuddy模拟验收.md')]);
  assert.equal(fs.readFileSync(r.files[0],'utf8'),correct+'\n');
  f.visit('submit',packet);f.visit('ack',{id:j.id});
  assert.equal(f.flow.syncAcknowledgements(f.grant,f.send('poll',{ready:true})),1);
  await f.restart();
  assert.equal(f.db.job(j.id).ackAt,f.now());assert.equal(await f.status(),'paused');
  await assert.rejects(f.flow.execute(claim,f.grant,new AbortController().signal));
  assert.equal((await f.run()).j.status,'failed');
  assert.equal(f.seen.calls.length,1);assert.equal(f.db.countBuddy(f.now()),1);
});

test('WorkBuddy CLI　正式整理只读专属资料，追问限同配对、同账号、同员工的成功单',async t=>{
  const f=await fixture(t),s=f.seen;
  const trial=await f.run();
  s.mode='enabled';s.response=p=>marked(p,'模拟整理正文');
  assert.equal((await f.run('追问验收',{parent:trial.id})).j.status,'failed');
  const a=await f.run('首个正式任务');
  assert.equal(a.j.status,'done');assert.equal(a.r.text,'模拟整理正文');
  const b=await f.run('继续汇总',{parent:a.id});
  assert.equal(b.j.status,'done');
  const task=JSON.parse(s.calls[2].payload.split('\n').at(-1));
  assert.deepEqual(task.inputs,[{name:'记录.md',content:'BUDDY_PRIVATE_FIXTURE'}]);
  assert.equal(task.history.length,1);assert.equal(task.history[0].question,'首个正式任务');
  assert.equal(task.history[0].answer,a.r.text);
  assert.doesNotMatch(s.calls[2].payload,/CODEX_PRIVATE_FIXTURE|模拟库存\.csv/);
  assert.equal((await f.run('转给另一员工',{parent:a.id,outer:''})).j.status,'failed');
  s.accountKey=other;
  assert.equal((await f.run('跨账号追问',{parent:b.id})).j.status,'failed');
  s.accountKey=account;
  for(const [pairId,target] of [[randomUUID(),buddy],[f.grant.pairId,undefined]]){
    const j=f.db.begin(randomUUID(),pairId,f.now());
    Object.assign(j,{status:'done',buddyAccount:account,target});f.db.save(j);
    f.db.remember(j,{question:'隔离问题',answer:'隔离答复',parent:'',files:[]});
    assert.equal((await f.run('不允许带入的追问',{parent:j.id})).j.status,'failed');
  }
  assert.equal(s.calls.length,3);assert.equal(f.db.countBuddy(f.now()),3);
  assert.equal(fs.readFileSync(join(f.root,'WorkBuddy资料','记录.md'),'utf8'),'BUDDY_PRIVATE_FIXTURE');
});

test('WorkBuddy CLI　登录缺失、标记不符、模式不符、授权失效均不能启动或计次',async t=>{
  const f=await fixture(t),s=f.seen;
  s.config='setup';assert.equal(await f.status(),'setup');
  assert.equal((await f.run()).j.status,'failed');
  s.config='cli';s.login=false;
  assert.ok(!['ready','test'].includes(await f.status()));
  assert.equal((await f.run()).j.status,'failed');
  s.login=true;
  s.kind='oauth';assert.equal((await f.run()).j.status,'failed');s.kind='cli';
  s.accountKey='';assert.equal((await f.run()).j.status,'failed');s.accountKey=account;
  s.mode='expired';assert.equal((await f.run()).j.status,'failed');s.mode='test';
  for(const [text,outer,inner] of [['不允许的验收文字',buddy,buddy],[trialText,buddy,''],[trialText,'',buddy],
      ['【WorkBuddy】交给错误员工','',''],['【项目 demo】开发',buddy,buddy],['【Codex】错误标记',buddy,buddy]]){
    assert.equal((await f.run(text,{outer,inner})).j.status,'failed');
  }
  s.mode='enabled';assert.equal((await f.run()).j.status,'failed');
  s.accepting=false;assert.equal((await f.run('已暂停')).j.status,'failed');
  assert.equal(s.calls.length,0);assert.equal(f.db.countBuddy(f.now()),0);
});

test('WorkBuddy CLI　首次检查后登录变更阻止发送，已发送后变更拒绝交付',async t=>{
  const f=await fixture(t),s=f.seen;
  s.beforePoll=()=>{if(s.auth.length)s.accountKey=other};
  assert.equal((await f.run()).j.status,'failed');
  assert.equal(s.calls.length,0);assert.equal(f.db.countBuddy(f.now()),0);
  s.beforePoll=null;s.accountKey=account;
  s.response=p=>{s.accountKey=other;return marked(p,correct)};
  const {j,r}=await f.run();
  assert.equal(j.status,'uncertain');assert.equal(s.calls.length,1);
  assert.equal(f.db.countBuddy(f.now()),1);assert.deepEqual(r.files,[]);
});

test('WorkBuddy CLI　已登记但发送前撤销执行权，回调拦截且不自动重试',async t=>{
  const f=await fixture(t);
  let prompts=0;
  f.seen.enterCLI=()=>{f.seen.accepting=false};
  f.seen.response=p=>{prompts++;return marked(p,correct)};
  const {j,r}=await f.run();
  assert.equal(j.status,'uncertain');assert.equal(f.seen.calls.length,1);
  assert.equal(prompts,0);assert.equal(f.db.countBuddy(f.now()),1);
  assert.equal(verifiedDelivery(f.root,f.grant.pairId,account),false);
  assert.deepEqual(r.files,[]);
});

for(const [label,response] of [
  ['超时',()=>{throw Error('CLI_PRIVATE_TIMEOUT')}],
  ['起始标记错位',p=>'其他输出\n'+marked(p,correct)],
  ['结束标记错位',p=>marked(p,correct)+'\n其他输出'],
  ['结束标记不一致',p=>p+'\n'+correct+'\nEND-'+p.slice(0,-1)+(p.endsWith('X')?'Y':'X')],
  ['重复答复',p=>[marked(p,correct),marked(p,correct)].join('\n')],
  ['计算结果错误',p=>marked(p,correct.replace('147','148'))],
  ['疑似敏感输出',p=>marked(p,correct+'\npassword = "fixture-private-123"')]
]){
  test('WorkBuddy CLI　'+label+'后保留一次计数，不交付、不重发',async t=>{
    const f=await fixture(t);f.seen.response=response;
    const {j,r,packet}=await f.run();
    assert.equal(j.status,'uncertain');assert.equal(j.proof,undefined);
    assert.deepEqual(r.files,[]);assert.equal(r.proof,'');
    assert.doesNotMatch(r.text,/CLI_PRIVATE|fixture-private|棉布|148|SJ-/);
    assert.equal(fs.existsSync(join(f.root,'成果',j.id)),false);
    assert.equal(f.db.read(j.id,f.grant.pairId,f.now()),null);
    assert.equal(verifiedDelivery(f.root,f.grant.pairId,account),false);
    f.visit('submit',packet);
    await f.restart();
    await assert.rejects(f.flow.recover(j.id,f.grant));
    assert.equal((await f.run()).j.status,'failed');
    assert.equal(f.db.countBuddy(f.now()),1);assert.equal(f.seen.calls.length,1);
  });
}

test('WorkBuddy CLI　中转确认丢失后重启只补传相同结果密文，绝不再次调用 CLI',async t=>{
  const f=await fixture(t),{claim,id}=await f.prepare();
  f.seen.loseReceipt=true;
  await assert.rejects(f.flow.execute(claim,f.grant,new AbortController().signal),/模拟回包丢失/);
  assert.ok(f.db.job(id).outbox);assert.equal(f.seen.calls.length,1);
  assert.equal(verifiedDelivery(f.root,f.grant.pairId,account),false);
  await f.restart();
  await f.flow.recover(id,f.grant);
  const {j,r}=await f.result(id);
  assert.equal(j.status,'done');assert.ok(j.received);assert.equal(j.outbox,undefined);
  assert.equal(verifiedDelivery(f.root,f.grant.pairId,account),true);
  assert.equal(r.text,correct);assert.equal(f.seen.finish.length,2);
  assert.deepEqual(f.seen.finish[0],f.seen.finish[1]);
  assert.equal(f.seen.calls.length,1);assert.equal(f.db.countBuddy(f.now()),1);
});

test('WorkBuddy CLI　超过五次仍接单，跨重启不清零，追问仍核对账号，按北京时间换日',async t=>{
  const f=await fixture(t),s=f.seen;
  s.mode='enabled';assert.equal(await f.status(),'ready');
  for(let i=0;i<5;i++)assert.equal((await f.run('文档整理 '+i)).j.status,'done');
  assert.equal(await f.status(),'ready');
  await f.restart();
  assert.equal(await f.status(),'ready');
  assert.equal(f.db.countBuddy(f.now()),5);
  const sixth=await f.run('第六次');
  assert.equal(sixth.j.status,'done');
  s.accountKey=other;
  assert.equal((await f.run('跨账号追问',{parent:sixth.id})).j.status,'failed');
  assert.equal(f.db.countBuddy(f.now()),6);assert.equal(s.calls.length,6);
  s.accountKey=account;
  f.advance(15*3600000);
  assert.equal(f.db.countBuddy(f.now()),0);
  assert.equal((await f.run('翌日整理')).j.status,'done');
  assert.equal(f.db.countBuddy(f.now()),1);assert.equal(s.calls.length,7);
});
