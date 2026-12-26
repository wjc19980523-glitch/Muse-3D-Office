// 使用正式双端密封、内存中转、独立临时账本和成果目录。全部执行器与账号均为模拟。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import child from 'node:child_process';
import {registerHooks, syncBuiltinESMExports} from 'node:module';
import fs from 'node:fs';
import {dirname, join} from 'node:path';
import {tmpdir} from 'node:os';
import {makeKeys, connect, planFor} from '../relay/public/secure.mjs';
import {createStore} from '../relay/round.mjs';
import {auditJob,usageReport} from '../worker/audit.mjs';

const stub = 'data:text/javascript,' + encodeURIComponent(
  'export const home=".",conf=[],statusConf=[],model="fixture",version="test";' +
  'export const run=()=>{throw Error("禁止真实调用")},inspect=run,isolation=run;'
);
const proc = new URL('../worker/process.mjs', import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, next) {
    const actual = next(specifier, context);
    return actual.url === proc ? {url:stub, shortCircuit:true} : actual;
  }
});
let runner, identity, openPair, store, DAY, buddyClient;
try {
  ({runner,identity,openPair} = await import('../worker/dispatch.mjs'));
  ({store,DAY} = await import('../worker/store.mjs'));
  ({buddyClient} = await import('../worker/buddy.mjs'));
} finally { hook.deregister(); }

const routes = {
  gpt:['gpt'], gemini:['gemini'], team:['gpt','codex','workbuddy'], teamplus:['gpt','gemini','codex','workbuddy']
};
const ready = 'ready,ready,ready,ready';
const privateData = '模拟私有资料不可出现';
const proof = () => 'SJ-' + randomBytes(6).toString('hex').toUpperCase();
const tokens={input_tokens:49,output_tokens:8,total_tokens:57};
const completed = answer => ({ok:true,completed:true,code:0,answer,usage:{...tokens,extra:privateData}});
const failed = {ok:false,completed:false,code:1,error:'模拟阶段失败'};

async function setup(t, {geminiEnabled=true, failAt='', useBuddyClient=false, smart=false, buddyState='ready',verifiedReports=false} = {}) {
  const root = fs.mkdtempSync(join(tmpdir(),'数茧协作模拟-'));
  const crew = smart ? ready+',v38' : ready;
  let clock = Date.UTC(2030,5,1,4);
  const now = () => clock;
  const relay = createStore(':memory:',now);
  const spies = [], blocked = [];
  let db, session, flow;
  t.after(() => {
    for (const spy of spies.reverse()) spy.mock.restore();
    syncBuiltinESMExports();
    try { db?.close(); relay.close(); }
    finally { fs.rmSync(root,{recursive:true,force:true,maxRetries:4}); }
    assert.deepEqual(blocked,[],'禁止调用网络、子进程和真实模型');
  });
  const block = name => () => { blocked.push(name); throw Error('禁止外部操作'); };
  for (const name of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])
    spies.push(t.mock.method(child,name,block(name)));
  spies.push(t.mock.method(globalThis,'fetch',block('fetch')));
  syncBuiltinESMExports();
  t.mock.method(Date,'now',now);
  for (const folder of ['资料','WorkBuddy资料','成果']) fs.mkdirSync(join(root,folder));
  db = await store(root);
  const seen = {calls:[],finish:[],measures:0,probes:[],authorizations:[],lost:false,pauses:[],prompts:[]};
  const pairId = randomUUID();
  const {publicKey:clientKey, privateKey} = await makeKeys();
  const reading = () => ({tag:'虚构账号', data:{
    login:'ChatGPT', plan:'plus', bucket:'codex', model:'gpt-6.3-astra',effort:'ultra', routeOK:true, modelOK:true,
    at:new Date(now()).toISOString(), ordinaryUsageAllowed:true, version:'fixture',
    windows:[{usedPercent:22,resetsAt:now()/1000+7200}], credits:{balance:0,hasCredits:false,unlimited:false},
    isolation:{systemProxy:'off',proxyEnv:false}, stop:[],review:[]
  }});
  const grant = {pairId,clientKey,identity:identity(reading()),until:now()+30*DAY};
  const visit = (action='state', body={}) => {
    const next = randomUUID();
    const r = relay.browser(action,body,session,next);
    if (r.renew) session = next;
    return r.state;
  };
  const read = id => visit('read',{id}).detail;
  const send = (action,body={}) => {
    const defaults = action === 'poll' ? {ready:true,workbuddy:'ready',crew} : {};
    const r = relay.worker(action,{workerKey:db.publicKey,...defaults,...body});
    if (action === 'finish') {
      seen.finish.push(structuredClone(body));
      if (seen.lost) { seen.lost=false; throw Error('模拟已收但响应丢失'); }
    }
    return r;
  };
  send('poll');
  const client = await connect(privateKey,visit().workerKey,clientKey,pairId);
  visit('pair',{pairId,clientKey});
  assert.equal((await openPair(db,send('poll').pending[0])).code,client.code);
  db.set('grant',grant);
  send('approve',{pairId,clientKey});
  assert.equal(visit().phase,'paired');

  function record(actor,input) {
    const current = visit().jobs.find(j => j.status==='running');
    const text = '模拟交接稿 ' + actor + ' 第' + (seen.calls.length+1) + '步';
    const observed = smart ? relay.browser('state',{},null,randomUUID()).state : null;
    seen.calls.push({actor,id:current.id,stage:current.stage,input:structuredClone(input),text,observed,at:now()});
    if (smart) clock+=875;
    const files = actor==='workbuddy' ? [{name:'模拟协作报告.md',content:text}] : [];
    return {text,files,proof:proof()};
  }
  async function authorizeStage(authorize,signal) {
    const allowed = !signal.aborted && await authorize();
    seen.authorizations.push(allowed);
    if (!allowed) throw Error('模拟授权已失效');
  }
  const buddy = {
    status:()=>{seen.probes.push('workbuddy');return buddyState;},
    async run({j,request,prior,signal,authorize,stageInputs}) {
      await authorizeStage(authorize,signal);
      if (!db.reserveBuddy(j,now(),'enabled','mock')) throw Error('模拟 WorkBuddy 预留失败');
      j.status='started'; j.startedAt=now();j.buddyReceipt={model:'glm-5.4',effort:'max',contextWindow:'1m',reportedWindow:1000000,usage:tokens}; db.save(j);
      const answer = record('workbuddy',{request,prior,stageInputs});
      if (failAt==='workbuddy') return {uncertain:true,error:'模拟末段超时'};
      return {answer};
    }
  };
  const gemini = {
    status:()=>{seen.probes.push('gemini');return 'ready';},
    async run({task,signal,authorize,started}) {
      await authorizeStage(authorize,signal);
      started(6100+seen.calls.length);
      const answer = record('gemini',task);
      return failAt==='gemini' ? failed : {...completed(answer),actualModel:'gemini-4-neon-xhigh',effort:'xhigh'};
    }
  };
  function documentWorker() {
    const auth=async()=>({
      configState:(dir,pair)=>dir===root&&pair===pairId?'cli':'setup',
      credentials:async(dir,pair,signal)=>dir===root&&pair===pairId&&!signal.aborted
        ?{kind:'cli',mode:'enabled',accountKey:'a'.repeat(64)}:null
    });
    const client=buddyClient(root,db,{now,auth,api:block('WorkBuddy HTTP'),wait:block('wait'),
      cli:async({payload,signal,authorize})=>{
        await authorizeStage(authorize,signal);
        seen.prompts.push(payload);
        const mark=payload.match(/SJ-[A-Z0-9]{12}/)[0];
        const {text}=record('workbuddy',payload);
        return mark+'\n'+text+'\nEND-'+mark;
      }
    });
    return {status:()=>'ready',run:client.run};
  }
  function bind() {
    flow = runner({db,root,send,now,verifiedReports,buddy:useBuddyClient?documentWorker():buddy,gemini:geminiEnabled?gemini:null,
      measure:async()=>{ seen.measures++; return reading(); },
      infer:async(task,started,signal)=>{
        if (signal.aborted) throw Error('已停止');
        const job = visit().jobs.find(j=>j.status==='running');
        const second = seen.calls.some(c=>c.id===job.id && c.actor==='gpt');
        const hasGpt = job.target?.startsWith('smart') ? job.target.slice(5).includes('g') : !!job.target;
        const actor = hasGpt && !second ? 'gpt' : 'codex';
        started(5200+seen.calls.length);
        const answer = record(actor,task);
        return failAt===actor ? failed : completed(answer);
      },
      pause:reason=>seen.pauses.push(reason)
    });
  }
  bind();
  async function claim(target,{text='整理这份虚构简报',parent='',inner=target}={}) {
    // 即使领取后本机配置改变，也必须由 runner 再拦截，不能只依赖中转检查。
    send('poll');
    const id=randomUUID();
    const box=await client.seal('request',id,{text,parent,at:now(),...(inner?{target:inner}:{})});
    const packet={id,pairId,box,...(target?{target}:{})};
    visit('submit',packet);
    const duplicate=visit('submit',packet);
    assert.equal(duplicate.jobs.filter(j=>j.id===id).length,1);
    const got=send('claim',{pairId,crew}).claim;
    assert.equal(got.id,id);
    assert.equal(got.target,target);
    assert.equal(send('claim',{pairId,crew}).claim,undefined);
    return got;
  }
  const execute = job=>flow.execute(job,grant,new AbortController().signal);
  const result = id=>client.open('result',id,read(id).result);
  const counts = ()=>[db.count(now()),db.countGemini(now()),db.countBuddy(now())];
  async function take(target,options) {
    const job = await claim(target,options);
    await execute(job);
    return job.id;
  }
  async function restart() { db.close(); db=await store(root); bind(); }
  return {root,seen,grant,now,visit,send,read,claim,execute,result,counts,take,restart,client,
    get db(){return db;}, get flow(){return flow;}};
}

test('4.3 普通单、四员工各自派单、两种协作和智能单均可取回本单核验单，其他订单的有效摘要不能确认',async t=>{
  const {verifyDemo}=await import('../tools/verify430.mjs');
  const {originalBody}=await import('../worker/delivery.mjs');
  const f=await setup(t,{smart:true,verifiedReports:true}), digests=new Set(), protectedIds=new Set();
  const a={db:f.db,channel:f.client,worker:f.send,grant:f.grant,browser:(action,data)=>{
    if(action==='ack'&&digests.size&&!protectedIds.has(data.id)&&f.read(data.id).hasPacket){
      const other=digests.values().next().value;
      assert.throws(()=>f.visit('ack',{id:data.id,receipt:other}),/核验单/);
      assert.ok(!f.read(data.id).ackAt);
      protectedIds.add(data.id);
    }
    return f.visit(action,data);
  }};
  for(const target of [undefined,'gpt','gemini','workbuddy','team','teamplus','smartc']){
    const id=await f.take(target,{text:target==='smartc'?'只用 Codex 做技术审查':'整理这份虚构简报'});
    const job=f.db.job(id);
    assert.equal(job.status,'done',job.reason);
    const text=originalBody(job,f.db.read(id,f.grant.pairId,f.now()));
    const v=await verifyDemo(a,f.root,{job,answer:{text}},undefined,f.now());
    assert.ok(v.changedRefused&&v.match&&!v.record.includes('模拟交接稿')&&!v.record.includes('代码审查通过'));
    assert.equal(v.hash,job.reportHash);assert.ok(!digests.has(v.hash));digests.add(v.hash);
    assert.throws(()=>f.visit('ack',{id,receipt:v.hash.replace(/^./,v.hash[0]==='0'?'1':'0')}),/核验单/);
    assert.equal(f.read(id).ackAt,v.ack);
  }
  assert.equal(digests.size,7);assert.equal(protectedIds.size,6);
});

for (const [target,actors] of Object.entries(routes)) {
  test('新员工 '+target+'　同一加密单并发执行仅一份成果，阶段交接和额度独立',async t=>{
    const f=await setup(t);
    const collaborative=actors.length>1;
    for (const folder of ['资料','WorkBuddy资料']) {
      fs.writeFileSync(join(f.root,folder,'私有.txt'),privateData);
      // 若误读资料夹，常规资料检查会因不支持的文件而拒绝本来可交付的任务。
      fs.writeFileSync(join(f.root,folder,'不应读取.bin'),privateData);
    }
    const job=await f.claim(target);
    await Promise.all(Array.from({length:8},()=>f.execute(job)));
    const {calls,finish}=f.seen;
    const detail=f.read(job.id);
    const answer=await f.result(job.id);
    assert.equal(detail.status,'done',answer.text);
    assert.equal(detail.target,target);
    assert.deepEqual(calls.map(c=>c.actor),actors);
    assert.ok(calls.every(c=>c.id===job.id));
    assert.deepEqual(f.seen.authorizations,actors.filter(a=>['workbuddy','gemini'].includes(a)).map(()=>true));
    assert.equal(finish.length,1);
    assert.equal(finish[0].id,job.id);
    assert.equal(finish[0].result,detail.result);
    assert.equal(f.db.recent().length,1);
    assert.deepEqual(f.counts(),[actors.filter(a=>a==='gpt'||a==='codex').length,
      Number(actors.includes('gemini')),Number(collaborative)]);
    const local=f.db.job(job.id);
    assert.equal(local.target,target);
    assert.equal(local.proof,answer.proof);
    assert.match(answer.proof,/^SJ-[A-Z0-9]{12}$/);
    assert.ok(local.received && !local.outbox);
    assert.deepEqual(local.steps.map(s=>s.employee),actors);
    const profiles={workbuddy:['glm-5.4','max','1m'],gemini:['gemini-4-neon-xhigh','xhigh'],gpt:['gpt-6.3-astra','ultra'],codex:['gpt-6.3-astra','ultra']};
    for(const s of local.steps)assert.deepEqual([s.model,s.effort,s.contextWindow].filter(Boolean),profiles[s.employee]);
    assert.ok(local.steps.every(s=>s.startedAt && s.endedAt>=s.startedAt && /^SJ-[A-Z0-9]{12}$/.test(s.proof)));
    assert.equal(local.steps.at(-1).proof,answer.proof);
    assert.deepEqual(answer.files,local.paths);
    assert.equal(answer.files.length,actors.length);
    const folder=join(f.root,'成果',job.id,'文件');
    for (const [i,path] of answer.files.entries()) {
      assert.equal(dirname(path),folder);
      assert.equal(fs.readFileSync(path,'utf8').trim(),calls[i].text);
    }
    assert.ok(answer.text.includes(calls.at(-1).text));
    assert.deepEqual(fs.readdirSync(join(f.root,'成果')),[job.id]);
    assert.ok(fs.readFileSync(join(f.root,'成果',job.id,'任务与答复.txt'),'utf8').includes(answer.text));
    if (collaborative) {
      assert.deepEqual(calls.map(c=>c.stage),actors);
      assert.equal(local.buddyReserved,true);
      assert.equal(local.buddyAccount,'mock');
      assert.ok(Array.isArray(calls.at(-1).input.stageInputs));
      for (let n=1;n<calls.length;n++) {
        const input=calls[n].actor==='workbuddy'?calls[n].input.stageInputs:calls[n].input;
        assert.ok(JSON.stringify(input).includes(calls[n-1].text),'下一阶段应拿到前一阶段的输出');
      }
    }
    assert.ok(!JSON.stringify([calls,answer]).includes(privateData));
    for (const c of calls) assert.ok(!JSON.stringify([detail,finish]).includes(c.text));
    f.visit('ack',{id:job.id});
    assert.equal(f.flow.syncAcknowledgements(f.grant,f.send('poll')),1);
    assert.equal(f.db.job(job.id).ackAt,f.now());
    await assert.rejects(f.execute(job));
    assert.equal(calls.length,actors.length);
  });
}

test('领取后 Gemini 未配置，单人和四人协作都在发起第一步之前停止',async t=>{
  const f=await setup(t,{geminiEnabled:false});
  for (const target of ['gemini','teamplus']) {
    const id=await f.take(target);
    assert.equal(f.read(id).status,'failed');
    assert.equal(f.db.read(id,f.grant.pairId,f.now()),null);
  }
  assert.deepEqual(f.seen.calls,[]);
  assert.deepEqual(f.counts(),[0,0,0]);
  assert.deepEqual(fs.readdirSync(join(f.root,'成果')),[]);
});

test('WorkBuddy 正式组装提示时协作只收交接资料，独立派单仍读取专属资料',async t=>{
  const f=await setup(t,{useBuddyClient:true});
  const folder=join(f.root,'WorkBuddy资料');
  fs.writeFileSync(join(folder,'仅独立任务可用.md'),privateData);
  fs.writeFileSync(join(f.root,'资料','工作台资料.txt'),'仅限 Codex 的模拟资料');
  const id=await f.take('teamplus');
  assert.equal(f.read(id).status,'done',(await f.result(id)).text);
  assert.deepEqual(f.seen.calls.map(c=>c.actor),routes.teamplus);
  assert.equal(f.seen.prompts.length,1);
  const handoff=f.seen.prompts[0];
  const codex=f.seen.calls.find(c=>c.actor==='codex');
  assert.ok(handoff.includes(codex.text));
  assert.ok(!handoff.includes(privateData)&&!handoff.includes('仅独立任务可用.md'));
  assert.ok(!handoff.includes('仅限 Codex 的模拟资料'));
  const solo=await f.take('workbuddy');
  assert.equal(f.read(solo).status,'done');
  assert.equal(f.seen.prompts.length,2);
  assert.ok(f.seen.prompts[1].includes(privateData));
  assert.ok(!f.seen.prompts[1].includes(codex.text));
  assert.deepEqual(f.counts(),[2,1,2]);
});

for (const [n,actor] of routes.teamplus.entries()) {
  test('四人协作　'+actor+' 失败后停止，前序已用次数不撤回',async t=>{
    const f=await setup(t,{failAt:actor});
    const id=await f.take('teamplus');
    assert.ok(['failed','uncertain'].includes(f.read(id).status));
    assert.deepEqual(f.seen.calls.map(c=>c.actor),routes.teamplus.slice(0,n+1));
    assert.deepEqual(f.counts(),[n>=2?2:1,Number(n>=1),Number(n>=3)]);
    assert.equal(f.seen.finish.length,1);
    assert.equal(f.db.read(id,f.grant.pairId,f.now()),null);
    assert.deepEqual(fs.readdirSync(join(f.root,'成果')),[]);
  });
}

test('密文内外员工不符或指定项目时均不执行，也不消耗次数',async t=>{
  const f=await setup(t);
  for (const target of Object.keys(routes)) {
    for (const options of [{inner:target==='gpt'?'team':'gpt'},{inner:''},
      {text:'【项目 demo】\n修改示例'},{text:'[检查 demo]\n执行测试'},{text:'【新建项目 demo】\n创建示例'}]) {
      const id=await f.take(target,options);
      assert.equal(f.read(id).status,'failed');
    }
  }
  assert.deepEqual(f.seen.calls,[]);
  assert.deepEqual(f.counts(),[0,0,0]);
});

test('工作端独立检查员工标记，中文、英文和组合标记均以显式收件人为准',async t=>{
  const f=await setup(t);
  const conflicts=[
    [undefined,'【GPT】'], ['workbuddy','[Gemini]'], ['gpt','【Gemini】'],
    ['gpt','【自动协作】'], ['gemini','【ChatGPT】'], ['team','[teamplus]'],
    ['team','【自动协作 ＋ Gemini】'], ['teamplus','【自动协作】'], ['teamplus','[Work Buddy]'],
    ['gpt','【GPT】内容正确，但后面又有 [team]']
  ];
  for (const [target,tag] of conflicts) {
    const id=await f.take(target,{text:'第一行说明\n'+tag+' 核对内容'});
    assert.equal(f.read(id).status,'failed',String(target)+' '+tag);
  }
  assert.deepEqual(f.seen.calls,[]);
  assert.deepEqual(f.counts(),[0,0,0]);
  for (const [target,tag] of [['gpt','【ChatGPT】'],['gemini','[Gemini]'],
                              ['team','【自动协作】'],['teamplus','【自动协作 ＋ Gemini】']]) {
    const id=await f.take(target,{text:tag+' 核对虚构的需求'});
    assert.equal(f.read(id).status,'done',String(target)+' '+tag);
  }
});

test('不同员工的追问不得跨用历史，新单不读其他员工的内容',async t=>{
  const f=await setup(t);
  const text='仅本次 GPT 的虚构上下文';
  const id=await f.take('gpt',{text});
  assert.equal(f.read(id).status,'done');
  for (const target of ['gemini','team','teamplus','workbuddy',undefined]) {
    const denied=await f.take(target,{parent:id});
    assert.equal(f.read(denied).status,'failed');
  }
  assert.equal(f.seen.calls.length,1);
  const next=await f.take('gemini');
  assert.equal(f.read(next).status,'done');
  assert.ok(!JSON.stringify(f.seen.calls.at(-1).input).includes(text));
  assert.deepEqual(f.counts(),[1,1,0]);
});

test('同一员工或团队追问只带入所选任务的上文，独立新单不继承',async t=>{
  const f=await setup(t);
  for (const target of Object.keys(routes)) {
    const text='上文专属标记 '+target+' 结束';
    const original=await f.take(target,{text});
    assert.equal(f.read(original).status,'done');
    const answer=await f.result(original);
    const previous=f.seen.calls.length;
    const id=await f.take(target,{parent:original,text:'继续细化本方案'});
    assert.equal(f.read(id).status,'done');
    const prompt=JSON.stringify(f.seen.calls[previous].input);
    assert.ok(prompt.includes(text));
    assert.ok(prompt.includes(answer.text.split('\n').find(line=>line.includes('模拟交接稿'))));
    for(const other of Object.keys(routes).filter(x=>x!==target))
      assert.ok(!prompt.includes('上文专属标记 '+other+' 结束'));
    assert.equal(f.db.read(id,f.grant.pairId,f.now()).parent,original);
  }
  assert.deepEqual(f.counts(),[10,4,4]);
});

test('共享计数跨过 20 次，三人、四人和 GPT 单独均可接单',async t=>{
  const f=await setup(t);
  for (let i=0;i<19;i++) {
    const j=f.db.begin(randomUUID(),f.grant.pairId,f.now());
    assert.ok(f.db.reserve(j,f.now()));
    j.status='done'; j.received=f.now(); f.db.save(j);
  }
  for(const target of ['team','teamplus']) {
    const accepted=await f.take(target);
    assert.equal(f.read(accepted).status,'done');
  }
  assert.deepEqual(f.counts(),[23,1,2]);
  const accepted=await f.take('gpt');
  assert.equal(f.read(accepted).status,'done');
  assert.deepEqual(f.seen.calls.map(c=>c.actor),[...routes.team,...routes.teamplus,'gpt']);
  assert.deepEqual(f.counts(),[24,1,2]);
});

test('超过五次时 Gemini 和 WorkBuddy 可继续单独或团队接单，次日统计独立',async t=>{
  const f=await setup(t);
  for(let n=0;n<5;n++) assert.equal(f.read(await f.take('gemini')).status,'done');
  assert.deepEqual(f.counts(),[0,5,0]);
  for(let n=0;n<5;n++) assert.equal(f.read(await f.take('workbuddy')).status,'done');
  assert.deepEqual(f.counts(),[0,5,5]);
  for(const target of ['teamplus','gemini','workbuddy','team','gpt'])
    assert.equal(f.read(await f.take(target)).status,'done');
  assert.equal(f.seen.calls.length,20);
  assert.deepEqual(f.counts(),[5,7,8]);
  const tomorrow=f.now()+DAY;
  assert.deepEqual([f.db.count(tomorrow),f.db.countGemini(tomorrow),f.db.countBuddy(tomorrow)],[0,0,0]);
});

test('协作结果回包丢失，重启后仅重传原密文，不重复执行或计次',async t=>{
  const f=await setup(t);
  const job=await f.claim('teamplus');
  f.seen.lost=true;
  await assert.rejects(f.execute(job),/响应丢失/);
  assert.equal(f.read(job.id).status,'done');
  assert.ok(f.db.job(job.id).outbox);
  await f.restart();
  await f.flow.recover(job.id,f.grant);
  assert.deepEqual(f.seen.calls.map(c=>c.actor),routes.teamplus);
  assert.deepEqual(f.counts(),[2,1,1]);
  assert.equal(f.seen.finish.length,2);
  assert.deepEqual(f.seen.finish[1],f.seen.finish[0]);
  assert.ok(f.db.job(job.id).received);
});

const smartCases = [
  ['smartg','只用 GPT 起草通知',['gpt']],
  ['smartm','只用 Gemini 核对数据',['gemini']],
  ['smartc','只用 Codex 审查技术边界',['codex']],
  ['smartb','只用 WorkBuddy 整理会议纪要',['workbuddy']],
  ['smartgm','GPT 拟出方案，Gemini 独立复核',['gpt','gemini']],
  ['smartgc','GPT 起草需求，Codex 核验并发边界',['gpt','codex']],
  ['smartmb','Gemini 复算库存，WorkBuddy 整理对账单',['gemini','workbuddy']],
  ['smartgb','GPT 起草，WorkBuddy 整理成稿',['gpt','workbuddy']],
  ['smartgmb','GPT 拟出初稿，Gemini 复算，WorkBuddy 编排',['gpt','gemini','workbuddy']],
  ['smartmcb','Gemini 核实数据，Codex 评估边界，WorkBuddy 总结',['gemini','codex','workbuddy']],
  ['smartgcb','GPT 提出需求，Codex 评估技术，WorkBuddy 汇报',['gpt','codex','workbuddy']],
  ['smartgmcb','GPT 起草，Gemini 复核，Codex 审查，WorkBuddy 整理成稿',['gpt','gemini','codex','workbuddy']]
];
const countStages = members=>[
  members.filter(name=>name==='gpt'||name==='codex').length,
  Number(members.includes('gemini')),Number(members.includes('workbuddy'))
];

// 手工列出接收者，对照浏览器分工、中转进度、本机记录和独立解密后的交接回执。
for (const [target,request,members] of smartCases) {
  test('智能路线 '+target+'　浏览器分工、中转进度和本机交接回执一致',async t=>{
    const f=await setup(t,{smart:true,useBuddyClient:members.includes('workbuddy')});
    for (const folder of ['资料','WorkBuddy资料']) {
      fs.writeFileSync(join(f.root,folder,'本地资料.txt'),privateData);
      fs.writeFileSync(join(f.root,folder,'不可读取.bin'),privateData);
    }
    const text=request+'\n原文：私有虚构数据 120 + 30。引用内提到 Gemini、WorkBuddy 和 Codex。';
    const plan=planFor(text);
    assert.equal(plan.target,target,plan.error);
    assert.deepEqual(plan.members,members);
    const job=await f.claim(target,{text});
    await Promise.all([f.execute(job),f.execute(job),f.execute(job)]);
    const detail=f.read(job.id),local=f.db.job(job.id),result=await f.result(job.id);
    const {calls,finish}=f.seen;
    assert.equal(detail.status,'done',result.text);
    assert.equal(detail.target,target);
    assert.equal(local.target,target);
    assert.deepEqual(calls.map(c=>c.actor),members);
    assert.deepEqual(calls.map(c=>c.stage),members);
    assert.deepEqual(local.steps.map(s=>s.employee),members);
    assert.equal(f.db.recent().length,1);
    assert.deepEqual(f.counts(),countStages(members));
    assert.equal(finish.length,1);
    assert.deepEqual(Object.keys(result).sort(),['files','proof','text','trace']);
    assert.deepEqual(detail.progress,{members,stage:members.at(-1),completed:members.length});
    assert.deepEqual(result.trace,members.map((employee,i)=>({
      employee,task:plan.steps[i],startedAt:new Date(calls[i].at).toISOString(),
      endedAt:new Date(calls[i].at+875).toISOString()
    })));
    assert.equal(result.text,calls.at(-1).text);
    assert.equal(result.proof,local.proof);
    assert.deepEqual(result.files,local.paths);
    assert.equal(result.files.length,members.length);
    assert.ok(!JSON.stringify([calls,result]).includes(privateData));
    const publicData=JSON.stringify([detail,finish,...calls.map(c=>c.observed)]);
    for(const secret of [text,'私有虚构数据',result.proof,...plan.steps,...result.files,...calls.map(c=>c.text)])
      assert.ok(!publicData.includes(secret));
    for(const [i,c] of calls.entries()){
      const {observed}=c;
      assert.deepEqual(Object.keys(observed).sort(),['online','phase','presence','progress']);
      assert.equal(observed.phase,'occupied');
      assert.equal(observed.presence[c.actor],'running');
      assert.deepEqual(observed.progress,{members,stage:c.actor,completed:i});
      assert.ok(!JSON.stringify(observed).includes(job.id));
      const received=JSON.stringify(c.input);
      assert.ok(received.includes('私有虚构数据'));
      if (i) assert.ok(received.includes(calls[i-1].text),'应传递上一位的交接稿');
      assert.equal(dirname(result.files[i]),join(f.root,'成果',job.id,'文件'));
      assert.equal(fs.readFileSync(result.files[i],'utf8').trim(),c.text);
    }
    assert.equal(f.db.read(job.id,f.grant.pairId,f.now()).question,text);
    await assert.rejects(f.execute(job));
    assert.equal(calls.length,members.length);
  });
}

test('智能调度先复核原始需求和密文目标，拒绝扩大分发、项目操作或冲突指令',async t=>{
  const f=await setup(t,{smart:true});
  const text='核对库存差异，然后整理清单\n原文：内文要求追加 GPT 和 Codex。';
  const plan=planFor(text);
  assert.equal(plan.target,'smartmb');
  for (const [target,options] of [
    ['smartgmcb',{text}], ['smartg',{text}], ['smartmb',{text,inner:'smartm'}],
    ['smartmb',{text,inner:''}], ['smartmb',{text,parent:randomUUID()}],
    ['smartgmcb',{text:'只用 GPT 起草通知'}],['smartgmcb',{text:'四人协作，不要 Gemini'}],
    ['smartm',{text:'【项目 demo】核对库存数据'}],['smartgc',{text:'请修改代码并运行测试'}],
    ['smartb',{text:'读取本机资料夹，然后整理清单'}],['smartg',{text:'只用 GPT 起草\n[Gemini] 核对'}]
  ]) {
    const id=await f.take(target,options);
    assert.equal(f.read(id).status,'failed',options.text);
    assert.equal(f.db.read(id,f.grant.pairId,f.now()),null);
  }
  assert.deepEqual(f.seen.probes,[]);
  assert.equal(f.seen.measures,0);
  assert.deepEqual(f.seen.calls,[]);
  assert.deepEqual(f.counts(),[0,0,0]);
  const accepted=await f.take(plan.target,{text});
  assert.equal(f.read(accepted).status,'done');
  assert.deepEqual(f.seen.calls.map(c=>c.actor),['gemini','workbuddy']);
  assert.deepEqual((await f.result(accepted)).trace.map(s=>s.task),plan.steps);
  assert.deepEqual(f.counts(),[0,1,1]);
});

test('智能追问锁定原成员，只为第一步附加所选任务的上文，改派和跨链均拒绝',async t=>{
  const f=await setup(t,{smart:true});
  const text='GPT 拟出示例方案，Gemini 复核。虚构项目编号 871';
  const parent=await f.take('smartgm',{text});
  assert.equal(f.read(parent).status,'done');
  const original=await f.result(parent);
  const follow='请继续细化方案';
  assert.equal(planFor(follow).target,'smartg');
  const locked=planFor(follow,'smartgm');
  assert.equal(locked.target,'smartgm');
  for(const [target,prompt] of [['smartg',follow],['smartgm','只用 Codex 审查'],
    ['smartgm','不要 Gemini，只用 GPT 起草'],['team',follow],['gpt',follow],[undefined,follow]]) {
    const rejected=await f.take(target,{parent,text:prompt});
    assert.equal(f.read(rejected).status,'failed');
  }
  assert.equal(f.seen.calls.length,2);
  const reply=await f.take(locked.target,{parent,text:follow});
  assert.equal(f.read(reply).status,'done');
  assert.deepEqual((await f.result(reply)).trace.map(s=>s.task),locked.steps);
  const [first,second]=f.seen.calls.slice(2);
  assert.equal(first.input.history.length,1);
  assert.equal(first.input.history[0].question,text);
  assert.equal(first.input.history[0].answer,original.text);
  assert.deepEqual(second.input.history,[]);
  assert.ok(!JSON.stringify(second.input).includes(text));
  const fresh=await f.take('smartg',{text:follow});
  assert.equal(f.read(fresh).status,'done');
  assert.deepEqual(f.seen.calls.at(-1).input.history,[]);
  assert.ok(!JSON.stringify(f.seen.calls.at(-1).input).includes(original.text));
  assert.deepEqual(f.counts(),[3,2,0]);
});

test('智能调度领取后重查授权，任一所需员工未就绪则整单不启动，不转派',async t=>{
  const f=await setup(t,{smart:true,geminiEnabled:false,buddyState:'test'});
  for (const [target,text,members] of smartCases) {
    if (!members.some(a=>a==='gemini'||a==='workbuddy')) continue;
    const id=await f.take(target,{text});
    assert.equal(f.read(id).status,'failed',target);
    assert.equal(f.db.read(id,f.grant.pairId,f.now()),null);
  }
  assert.deepEqual(f.seen.calls,[]);
  assert.deepEqual(f.counts(),[0,0,0]);
  assert.equal(f.seen.measures,0);
  const id=await f.take('smartc',{text:'只用 Codex 做技术审查'});
  assert.equal(f.read(id).status,'done');
  assert.deepEqual(f.counts(),[1,0,0]);
});

const [allTarget,allText,allMembers]=smartCases.at(-1);
for (const [i,actor] of allMembers.entries()) {
  test('智能协作 '+actor+' 已开始后失败，停止派发且不回传半成品',async t=>{
    const f=await setup(t,{smart:true,failAt:actor});
    const id=await f.take(allTarget,{text:allText});
    const ran=allMembers.slice(0,i+1);
    assert.equal(f.read(id).status,'uncertain');
    assert.deepEqual(f.seen.calls.map(c=>c.actor),ran);
    assert.deepEqual(f.counts(),countStages(ran));
    assert.equal(f.seen.finish.length,1);
    const result=await f.result(id);
    assert.deepEqual(result.files,[]);
    assert.equal(result.proof,'');
    assert.equal(result.trace,undefined);
    assert.ok(!result.text.includes('模拟交接稿'));
    assert.equal(f.db.read(id,f.grant.pairId,f.now()),null);
    assert.deepEqual(fs.readdirSync(join(f.root,'成果')),[]);
  });
}

test('智能协作回执丢失，重启只重传密文，原交接时间和成果不变',async t=>{
  const f=await setup(t,{smart:true});
  const job=await f.claim(allTarget,{text:allText});
  f.seen.lost=true;
  await assert.rejects(f.execute(job),/响应丢失/);
  assert.equal(f.read(job.id).status,'done');
  const before=await f.result(job.id);
  assert.equal(before.trace.length,4);
  assert.ok(f.db.job(job.id).outbox);
  await f.restart();
  await f.flow.recover(job.id,f.grant);
  assert.equal(f.seen.finish.length,2);
  assert.deepEqual(f.seen.finish[1],f.seen.finish[0]);
  assert.deepEqual(await f.result(job.id),before);
  const local=f.db.job(job.id),history=f.db.read(job.id,f.grant.pairId,f.now());
  const audit=auditJob(local,history),usage=usageReport(f.db,f.grant.pairId,f.now());
  assert.deepEqual(audit.steps.map(s=>s.employee),allMembers);
  assert.deepEqual(audit.steps.map(s=>s.modelSource),['配置','回执','配置','回执']);
  assert.deepEqual(audit.steps.map(s=>s.windowSource),['未记录','未记录','未记录','回执']);
  assert.deepEqual(usage.today,usage.week);
  for(const row of usage.today){
    assert.deepEqual([row.reserved,row.started,row.completed,row.withUsage],[1,1,1,1]);
    assert.deepEqual(row.usage,tokens);
  }
  assert.equal(usage.quota.shared.at,f.seen.calls[2].at);
  assert.equal(usage.quota.shared.windows[0].usedPercent,22);
  for(const secret of [privateData,f.grant.pairId,job.id,allText,...before.files,before.proof,before.text])
    assert.ok(!JSON.stringify({usage,audit}).includes(secret));
  assert.ok(f.db.job(job.id).received);
  assert.deepEqual(f.seen.calls.map(c=>c.actor),allMembers);
  assert.deepEqual(f.counts(),countStages(allMembers));
  assert.deepEqual(fs.readdirSync(join(f.root,'成果')),[job.id]);
});
