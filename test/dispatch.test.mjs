// 隔离的 Windows 派单测试。中转用内存库，两端使用正式 secure 模块。
// 本地库、文件均在本用例的临时目录中。身份、用量、CLI 事件和时钟全部合成。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createStore } from '../relay/round.mjs';
import { connect, makeKeys } from '../relay/public/secure.mjs';
import { DAY, store } from '../worker/store.mjs';

// 阻断 process.mjs 的初始化，不加载真实目录、CLI 或账号配置。
const substitute = 'data:text/javascript,' + encodeURIComponent(
  'export const home=".",conf=[],statusConf=[],model="fixture",version="test";' +
  'export const run=()=>{throw Error("禁止调用实际 CLI")},inspect=run,isolation=run;'
);
const target = new URL('../worker/process.mjs',import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, resolve) {
    const r = resolve(specifier,context);
    return r.url === target ? {url:substitute,shortCircuit:true} : r;
  }
});
let runner, identity, matchesIdentity, match, openPair, isUsable, recorder, report, history;
try {
  ({ runner,identity,matchesIdentity,match,openPair,isUsable } = await import('../worker/dispatch.mjs'));
  ({ recorder } = await import('../worker/execution.mjs'));
  ({ report,history } = await import('../worker/files.mjs'));
  await import('../worker/dev/job.mjs');
} finally { hook.deregister(); }

const question = '合成问题，按资料写文稿';
const source = '合成资料，仅限本地和任务上下文';
const content = '模拟生成的文件内容，不能随回包上传';
const privateTag = '仅用于本地确认的虚构账号标识';
const resultFile = '第三章 示例.md';
const file = (name,body) => ({name,content:body});

test('旧配对仅允许指定工作台升级，账号、套餐、代理、推理强度和额外积分仍须核验',()=>{
  const old={tag:'mock',data:{plan:'pro',bucket:'codex',model:'gpt-6.1-terra',isolation:{systemProxy:'off',proxyEnv:false}}};
  const grant={identity:identity(old)};
  const data={...old.data,login:'ChatGPT',model:'gpt-6.3-astra',effort:'ultra',routeOK:true,modelOK:true,ordinaryUsageAllowed:true,credits:{balance:0,hasCredits:false,unlimited:false},stop:[],review:[]};
  assert.ok(matchesIdentity(grant,{tag:old.tag,data}));
  assert.equal(matchesIdentity(grant,{tag:'someone',data}),false);
  for(const changed of [{model:'gpt-6.2-astra'},{effort:'high'},{effort:undefined},{bucket:'another'},{plan:'plus'},
    {isolation:{systemProxy:'loopback'}},{isolation:{systemProxy:'off',proxyEnv:true}},{modelOK:false},{routeOK:false},{credits:{balance:5,hasCredits:true}}])
    assert.equal(matchesIdentity(grant,{tag:old.tag,data:{...data,...changed}}),false);
  assert.ok(matchesIdentity({identity:identity({tag:old.tag,data})},{tag:old.tag,data}));
  assert.equal(grant.identity,identity(old));
});

async function setup(t,development=false) {
  const root = mkdtempSync(join(tmpdir(),'数茧 正式派单-'));
  const input = join(root,'资料'), output = join(root,'成果');
  mkdirSync(input); mkdirSync(output);
  let clock = Date.parse('2030-06-01T04:00:00.000Z');
  const now = () => clock;
  t.mock.method(Date,'now',now);
  const relay = createStore(':memory:',now);
  let db, flow, digest = null;
  t.after(() => {
    try { db?.close(); relay.close(); }
    finally { rmSync(root,{recursive:true,force:true,maxRetries:4}); }
  });
  const fake = {
    tasks:[], measures:0, notices:[], pauses:[], sent:[], started:[], reserved:[],
    beforeSend:null, afterSend:null, onMeasure:null, onRun:null, skipStart:false
  };
  function reading() {
    return {
      tag:privateTag,
      data:{
        login:'ChatGPT',account:'chatgpt',plan:'plus',routeOK:true,modelOK:true,model:'fixture',
        at:new Date(clock).toISOString(),version:'test-cli',bucket:'codex',ordinaryUsageAllowed:true,
        credits:{balance:0,hasCredits:false,unlimited:false},windows:[{usedPercent:17,resetsAt:Math.floor(clock/1000)+3600}],
        isolation:{systemProxy:'off',proxyEnv:false},stop:[],review:[]
      }
    };
  }
  function browse(action='state',body={}) {
    const replacement = randomUUID();
    const response = relay.browser(action,body,digest,replacement);
    if (response.renew) digest = replacement;
    return response.state;
  }
  function worker(action,body={}) {
    return relay.worker(action,{...body,workerKey:db.publicKey});
  }
  function poll(ready=flow.available()) {
    return worker('poll',{ready});
  }
  async function restart() {
    db?.close();
    db = await store(root);
    flow = runner({
      db,root,now,development,
      async send(action,body) {
        fake.sent.push({action,body:structuredClone(body)});
        fake.beforeSend?.(action,body);
        const result = worker(action,body);
        fake.afterSend?.(action,result);
        return result;
      },
      async measure(_salt,signal) {
        fake.measures++;
        const m = reading();
        fake.onMeasure?.(m,signal);
        return m;
      },
      async infer(task,started,signal) {
        const n = fake.tasks.push(structuredClone(task));
        const running = poll(false).runningId;
        fake.reserved.push(db.job(running)?.status);
        if (!fake.skipStart) started(4000+n);
        fake.started.push(db.job(running)?.status);
        const proof = 'SJ-'+randomBytes(6).toString('hex').toUpperCase();
        const answer = {proof,text:'合成回答 '+n,files:[file(resultFile,content+n)]};
        if (fake.onRun) return fake.onRun({task,answer,signal});
        const parser = recorder();
        for (const event of [
          {type:'thread.started',thread_id:randomUUID()},{type:'turn.started'},
          {type:'item.completed',item:{type:'agent_message',id:'item_0',text:JSON.stringify(answer)}},
          {type:'turn.completed',usage:{input_tokens:18,output_tokens:21}}
        ]) parser.line(event);
        return parser.finish({code:0},proof);
      },
      activity:(...items) => fake.notices.push(items),
      pause:msg => fake.pauses.push(msg)
    });
  }

  await restart();
  assert.equal(poll(false).paired,false);
  const {publicKey:clientKey,privateKey} = await makeKeys();
  const pairId = randomUUID();
  const fresh = browse();
  assert.equal(fresh.phase,'new');
  const client = await connect(privateKey,fresh.workerKey,clientKey,pairId);
  assert.equal(browse('pair',{pairId,clientKey}).phase,'pending');
  const waiting = poll(false);
  assert.equal(waiting.pending.length,1);
  const localPair = await openPair(db,waiting.pending[0]);
  assert.match(client.code,/^\d{8}$/);
  assert.ok(client.code === localPair.code,'客户端与 Windows 计算的核对码必须一致');
  assert.ok(!waiting.paired);
  const first = reading();
  assert.ok(isUsable(first));
  const grant = {pairId,clientKey,identity:identity(first),until:clock+30*DAY};
  db.set('grant',grant);
  const approved = worker('approve',{pairId,clientKey});
  assert.ok(match(grant,approved,clock));
  assert.equal(Date.parse(approved.expiresAt),grant.until);
  const old = digest;
  assert.equal(browse().phase,'paired');
  assert.ok(digest !== old);
  assert.ok(poll().paired);
  assert.equal(fake.tasks.length,0);

  async function packet(text=question,parent='',extra={}) {
    const id = randomUUID();
    const box = await client.seal('request',id,{text,parent,at:clock,...extra});
    return {pairId,id,box};
  }
  async function enqueue(...args) {
    const body = await packet(...args);
    browse('submit',body);
    return body;
  }
  const claim = () => worker('claim',{pairId}).claim;
  const execute = (job,signal=new AbortController().signal) => flow.execute(job,grant,signal);
  const read = id => browse('read',{id}).detail;
  const result = id => client.open('result',id,read(id).result);
  async function take(...args) {
    poll();
    const body = await enqueue(...args);
    const job = claim();
    assert.equal(job.id,body.id);
    await execute(job);
    return job.id;
  }
  return {
    root,input,output,relay,fake,grant,client,now,browse,worker,poll,restart,packet,enqueue,claim,
    execute,read,result,take,advance(ms) {clock+=ms;},
    get db() {return db;}, get flow() {return flow;}
  };
}

test('正式派单　配对后连续三单含追问，材料、成果、回执、确认与上下文全部对应', async t => {
  const f = await setup(t);
  const {fake,grant} = f;
  writeFileSync(join(f.input,'简报.txt'),source);
  const chain = [];
  let parent = '';
  for (let n=1;n<=3;n++) {
    f.advance(1000);
    f.poll();
    const text = question+n;
    const body = await f.enqueue(text,parent);
    const {id} = body;
    const state = f.browse('submit',body);
    assert.equal(state.jobs.length,n);
    assert.equal(state.jobs[0].status,'queued');
    assert.ok(!JSON.stringify(state).includes(text));
    const job = f.claim();
    assert.equal(job.id,id);
    assert.ok(!f.claim());
    assert.equal(f.read(id).status,'running');
    await f.execute(job);
    assert.equal(f.read(id).status,'done');
    const answer = await f.result(id);
    assert.match(answer.proof,/^SJ-[A-Z0-9]{12}$/);
    assert.equal(answer.proof,f.db.job(id).proof);
    assert.deepEqual(answer,{proof:answer.proof,text:'合成回答 '+n,files:[join(f.output,id,'文件',resultFile)]});
    assert.equal(fake.tasks.length,n);
    assert.deepEqual(fake.tasks.at(-1),{text,inputs:[file('简报.txt',source)],history:chain});
    const output = join(f.output,id);
    const summary = readFileSync(join(output,'任务与答复.txt'),'utf8');
    assert.ok(summary.includes(text) && summary.includes(answer.text));
    const artifact = join(output,'文件',resultFile);
    assert.equal(readFileSync(artifact,'utf8'),content+n);
    if (process.platform==='win32') assert.match(readFileSync(artifact+':Zone.Identifier','ascii'),/ZoneId=3/);
    chain.push({question:text,answer:answer.text,files:[file(resultFile,content+n)]});
    assert.deepEqual(f.db.read(id,grant.pairId,f.now()),{...chain.at(-1),parent});
    assert.equal(f.db.read(id,randomUUID(),f.now()),null);
    assert.ok(f.db.job(id).received && !f.db.job(id).outbox);
    f.browse('ack',{id});
    const ackTime = f.read(id).ackAt;
    f.advance(100);
    f.browse('ack',{id});
    assert.ok(ackTime);
    assert.equal(f.read(id).ackAt,ackTime);
    assert.equal(f.flow.syncAcknowledgements(grant,f.poll()),1);
    assert.equal(f.db.job(id).ackAt,Date.parse(ackTime));
    assert.equal(f.flow.syncAcknowledgements(grant,f.poll()),0);
    assert.equal(await f.flow.syncPaths(grant,f.poll()),undefined);
    assert.ok(!f.read(id).pathBox);
    const relayData = JSON.stringify([fake.sent, f.read(id)]);
    for (const item of [text,answer.text,answer.proof,content,resultFile,f.output,source,privateTag,'ChatGPT','input_tokens']) {
      assert.ok(!relayData.includes(item),'中转不应收到本机明文、回执或执行证据');
    }
    parent=id;
  }
  assert.deepEqual(history(f.db,grant.pairId,parent,f.now()),chain);
  assert.deepEqual(fake.reserved,['reserved','reserved','reserved']);
  assert.deepEqual(fake.started,['started','started','started']);
  assert.equal(fake.measures,3);
  assert.equal(f.db.count(f.now()),3);
  assert.equal(new Set(f.db.recent().map(j=>j.proof)).size,3);
  assert.ok(f.db.recent().every(j=>!j.execution.answer && j.execution.ok && j.execution.completed));
  report(f.root,f.db,'合成状态');
  const log = readFileSync(join(f.root,'工作台记录.txt'),'utf8');
  assert.ok(log.includes(parent) && log.includes(f.db.job(parent).proof));
  const reduced = JSON.stringify([fake.notices,f.db.recent(),log]);
  for (const item of [question,source,content,'合成回答',privateTag]) assert.ok(!reduced.includes(item));
  t.diagnostic('连续 3 单　执行前额度模拟预检 3 次，执行器 3 次，3 个独立回执。');
});

test('已读回补　同配对重启后只采用中转首次确认时间，拒绝越权及损坏的时间戳',async t=>{
  const f=await setup(t);
  const id=await f.take();
  f.advance(13000);
  const confirmed=f.browse('ack',{id}).jobs[0].ackAt;
  f.advance(60000);
  await f.restart();
  const r=f.poll(),grant=f.db.get('grant');
  assert.equal(f.flow.syncAcknowledgements({...grant,pairId:randomUUID()},r),0);
  assert.equal(f.flow.syncAcknowledgements(grant,{...r,acknowledged:[{id,ackAt:'oops'},{id,ackAt:new Date(f.now()+DAY).toISOString()},{id:randomUUID(),ackAt:confirmed}]}),0);
  assert.equal(f.db.job(id).ackAt,undefined);
  assert.equal(f.flow.syncAcknowledgements(grant,r),1);
  assert.equal(f.flow.syncAcknowledgements(grant,{...r,acknowledged:[{id,ackAt:new Date(f.now()).toISOString()}]}),0);
  assert.equal(f.db.job(id).ackAt,Date.parse(confirmed));
  assert.equal(f.fake.tasks.length,1);
});
test('旧单路径补充　已读不变、回传确认丢失后重传同一密文、原文及旧授权可追问',async t=>{
  const f=await setup(t);
  const id=await f.take();
  const j=f.db.job(id);delete j.paths;f.db.save(j);
  const ack=f.browse('ack',{id}).jobs[0].ackAt,initial=f.read(id);
  const h=f.db.read(id,j.pairId,f.now());
  const g=f.grant;
  f.fake.afterSend=a=>{if(a==='paths')throw Error('模拟回复丢失')};
  await f.flow.syncPaths(g,f.poll());
  assert.ok(f.db.job(id).pathUpdate);
  f.fake.afterSend=null;
  await f.restart();
  assert.equal(await f.flow.syncPaths(g,f.poll()),id);
  assert.equal(f.flow.syncAcknowledgements(g,f.poll()),1);
  const current=f.read(id);
  assert.equal(current.ackAt,ack);
  assert.equal(current.result,initial.result);
  assert.equal(current.box,initial.box);
  assert.equal(current.completedAt,initial.completedAt);
  const item=await f.client.open('result',id,current.pathBox);
  const path=join(f.output,id,'文件',resultFile);
  assert.deepEqual(item,{kind:'saved-paths-v1',proof:j.proof,paths:[path]});
  const uploads=f.fake.sent.filter(s=>s.action==='paths');
  assert.equal(uploads.length,2);
  assert.equal(uploads[0].body.pathBox,uploads[1].body.pathBox);
  assert.ok(!JSON.stringify(uploads).includes(resultFile));
  assert.equal(f.fake.tasks.length,1);
  assert.equal(f.db.count(f.now()),1);
  assert.deepEqual(f.db.read(id,g.pairId,f.now()),h);
  assert.equal(f.read(await f.take('基于上文继续',id)).status,'done');
  assert.equal(f.fake.tasks[1].history[0].files[0].name,resultFile);
  assert.ok(!JSON.stringify(f.fake.tasks[1]).includes(f.output));
});
test('旧单内容已变更　保留原单且不补传未经核对的文件路径',async t=>{
  const f=await setup(t),id=await f.take();
  const j=f.db.job(id);delete j.paths;f.db.save(j);
  const initial=f.read(id);
  writeFileSync(join(f.output,id,'文件',resultFile),'发生变更');
  await f.flow.syncPaths(f.grant,f.poll());
  assert.deepEqual(f.read(id),initial);
  assert.equal(f.db.job(id).paths,undefined);
  assert.equal(f.fake.sent.filter(s=>s.action==='paths').length,0);
});
test('历史上下文　只带明示父任务的最近三轮，独立新任务不携带前文', async t => {
  const f = await setup(t);
  let parent = '';
  for (let i=1;i<=5;i++) parent = await f.take('追问 '+i,parent);
  assert.deepEqual(f.fake.tasks[4].history.map(x=>x.question),['追问 2','追问 3','追问 4']);
  const id = await f.take('独立问题');
  assert.deepEqual(f.fake.tasks.at(-1).history,[]);
  assert.equal(f.read(id).status,'done');
  const orphan = await f.take('不存在的上下文',randomUUID());
  assert.equal(f.read(orphan).status,'failed');
  assert.equal(f.fake.tasks.length,6);
});

for (const drop of ['beforeSend','afterSend']) {
  test('断线恢复　'+(drop==='beforeSend'?'中转未收到结果':'中转已收到但确认丢失')+'，重启仅重传原密文', async t => {
    const f = await setup(t);
    const {id} = await f.enqueue();
    const job = f.claim();
    f.fake[drop] = action => { if (action==='finish') throw Error('模拟断线'); };
    await assert.rejects(f.execute(job),/模拟断线/);
    const queued = f.db.job(id);
    assert.equal(queued.status,'done');
    assert.ok(queued.outbox && !queued.received);
    assert.equal(f.read(id).status,drop==='beforeSend'?'running':'done');
    f.fake[drop] = null;
    await f.restart();
    const grant = f.db.get('grant');
    assert.ok(match(grant,f.poll(),f.now()));
    await f.flow.recover(id,grant);
    const sent = f.fake.sent.filter(item=>item.action==='finish');
    assert.equal(sent.length,2);
    assert.ok(sent[0].body.result===sent[1].body.result && sent[1].body.result===queued.outbox.result);
    assert.ok(!f.db.job(id).outbox && f.db.job(id).received);
    assert.equal((await f.result(id)).proof,queued.proof);
    await assert.rejects(f.execute(job));
    assert.equal(f.fake.tasks.length,1);
    assert.equal(f.db.count(f.now()),1);
  });
}

test('同单防重　浏览器反复提交、运行中重复调用、已完成后重放均不追加执行', async t => {
  const f = await setup(t);
  const body = await f.enqueue();
  const {id} = body;
  for (let i=0;i<4;i++) assert.equal(f.browse('submit',body).jobs.length,1);
  const job = f.claim();
  assert.equal(f.browse('submit',body).jobs.length,1);
  assert.ok(!f.claim());
  const task = f.execute(job);
  const repeated = f.execute(job);
  assert.ok(task===repeated);
  const busy = assert.rejects(f.execute({...job,id:randomUUID()}));
  await Promise.all([task,repeated,busy]);
  const completed = f.read(id);
  assert.equal(completed.status,'done');
  for (let i=0;i<4;i++) assert.equal(f.browse('submit',body).jobs[0].status,'done');
  const different = await f.client.seal('request',id,{text:'另一内容',parent:'',at:f.now()});
  assert.throws(()=>f.browse('submit',{...body,box:different}));
  f.poll();
  assert.ok(!f.claim());
  assert.equal(f.fake.tasks.length,1);
  assert.equal(f.fake.measures,1);
  assert.equal(f.fake.sent.filter(v=>v.action==='finish').length,1);
  assert.ok(f.read(id).result===completed.result);
});

test('单实例与崩溃恢复　丢失领取回包、占位后或启动后重启统一待核对，禁止重跑', async t => {
  const f = await setup(t);
  await assert.rejects(store(f.root),/已有接单窗口/);
  for (const phase of ['lost','reserved','started']) {
    f.poll();
    const {id} = await f.enqueue();
    const job = f.claim();
    if (phase!=='lost') {
      const j = f.db.begin(id,f.grant.pairId,f.now());
      assert.ok(f.db.reserve(j,f.now()));
      if (phase==='started') {
        j.status='started'; j.startedAt=f.now(); j.pid=1599;
        f.db.save(j);
      }
    }
    await f.restart();
    const active = f.poll();
    assert.equal(active.runningId,id);
    await f.flow.recover(id,f.grant);
    assert.equal(f.read(id).status,'uncertain');
    assert.equal(f.db.job(id).status,'uncertain');
    assert.match((await f.result(id)).text,/核对/);
    await assert.rejects(f.execute(job));
    assert.equal(f.fake.tasks.length,0);
  }
  assert.equal(f.db.count(f.now()),2);
  assert.deepEqual(readdirSync(f.output),[]);
});

test('主动停止及执行失败　无启动、缺少完成、超时和异常不得回传成功答案', async t => {
  const f = await setup(t);
  for (const kind of ['missing-start','exit','incomplete','timeout','interrupt']) {
    f.fake.skipStart=kind==='missing-start';
    f.fake.onRun = ({answer}) => {
      if (kind==='interrupt') throw Error('本地原始错误不会传给浏览器');
      return {ok:kind!=='timeout',answer,completed:kind!=='incomplete',code:kind==='exit'?1:0,
        uncertain:kind==='timeout'};
    };
    const id = await f.take();
    assert.equal(f.read(id).status,['timeout','interrupt'].includes(kind)?'uncertain':'failed');
    const result = await f.result(id);
    assert.ok(!result.proof && !result.files.length);
    assert.ok(!result.text.includes('原始错误') && !result.text.includes('合成回答'));
    assert.equal(f.db.read(id,f.grant.pairId,f.now()),null);
  }
  const controller = new AbortController();
  f.fake.onRun = ({answer}) => {
    controller.abort();
    return {ok:true,code:0,completed:true,answer};
  };
  f.poll();
  const {id} = await f.enqueue();
  await f.execute(f.claim(),controller.signal);
  assert.equal(f.db.job(id).status,'uncertain');
  assert.equal(f.db.job(id).outbox.status,'uncertain');
  f.worker('stop');
  assert.equal(f.read(id).status,'uncertain');
  assert.deepEqual(readdirSync(f.output),[]);
  assert.equal(f.db.count(f.now()),6);
  assert.equal(f.fake.tasks.length,6);
});

test('身份与计费门槛　登录、账号、套餐、用量桶、模型、代理或积分风险变化均提前暂停', async t => {
  const f = await setup(t);
  const variants = [
    m=>{m.data.login='API Key';},m=>{m.tag='另一账号';},m=>{m.data.plan='pro';},
    m=>{m.data.bucket='other';},m=>{m.data.model='different';},m=>{m.data.modelOK=false;},
    m=>{m.data.routeOK=false;},m=>{m.data.ordinaryUsageAllowed=null;},
    m=>{m.data.credits.balance=2;},m=>{m.data.credits.balance=null;},
    m=>{m.data.credits.hasCredits=true;},m=>{m.data.credits.unlimited=true;},
    m=>{m.data.stop=['窗口接近重置'];},m=>{m.data.review=['额外付款风险'];},
    m=>{m.data.isolation.systemProxy='loopback';},m=>{m.data.isolation.proxyEnv=true;}
  ];
  for (const change of variants) {
    f.fake.onMeasure=change;
    const id=await f.take();
    assert.equal(f.read(id).status,'failed');
    assert.match((await f.result(id)).text,/本机已暂停/);
    assert.ok(!f.db.job(id).reserved);
  }
  assert.equal(f.fake.pauses.length,variants.length);
  assert.equal(f.fake.measures,variants.length);
  assert.equal(f.fake.tasks.length,0);
  assert.equal(f.db.count(f.now()),0);
  f.fake.onMeasure = m => {m.data.at=new Date(f.now()-45001).toISOString();};
  assert.equal(f.read(await f.take()).status,'failed');
  assert.equal(f.fake.tasks.length,0);
});

test('资料与请求　异常格式、超时、附带指令字段、非法扩展名及超大资料均不执行', async t => {
  const f=await setup(t);
  for (const extra of [{command:'hello'},{text:''},{parent:'invalid'},{at:f.now()-600001},{text:'字'.repeat(6001)}]) {
    const id=await f.take(question,'',extra);
    assert.equal(f.read(id).status,'failed');
    assert.ok(!f.db.job(id).reserved);
  }
  for (const [name,value] of [
    ['bad.exe','x'],['过长.md','x'.repeat(65537)],['无效.txt',Buffer.from([0xff,0xfe])],
    ['凭据.txt','Authorization: Bearer '+'A'.repeat(30)],['二进制.txt','a\0b']
  ]) {
    const path=join(f.input,name);
    writeFileSync(path,value);
    const id=await f.take();
    assert.equal(f.read(id).status,'failed');
    assert.ok(!f.db.job(id).reserved);
    rmSync(path);
  }
  assert.equal(f.fake.tasks.length,0);
  assert.equal(f.fake.measures,0);
  assert.deepEqual(readdirSync(f.output),[]);
});

test('撤销　已确认配对失效后旧浏览器不能读单，资料历史及待发结果清除', async t => {
  const f=await setup(t);
  const id=await f.take();
  assert.ok(f.db.read(id,f.grant.pairId,f.now()));
  f.poll();
  const pending=await f.enqueue('本机已有未发送结果');
  f.fake.beforeSend=action=>{if(action==='finish')throw Error('网络中断');};
  await assert.rejects(f.execute(f.claim()));
  assert.ok(f.db.job(pending.id).outbox);
  const revoked=f.browse('revoke',{pairId:f.grant.pairId});
  assert.equal(revoked.phase,'new');
  assert.ok(!revoked.jobs);
  assert.ok(!match(f.grant,f.poll(),f.now()));
  f.db.forget();
  assert.equal(f.db.get('grant'),null);
  assert.equal(f.db.read(id,f.grant.pairId,f.now()),null);
  assert.ok(!f.db.job(pending.id).outbox);
  assert.throws(()=>f.read(id));
  assert.throws(()=>f.browse('submit',pending));
  assert.equal(f.fake.tasks.length,2);
});

test('撤销竞态　模拟读取额度后浏览器解除授权，Windows 最后一次查询拦截推理', async t => {
  const f=await setup(t);
  f.fake.onMeasure=()=>f.browse('revoke',{pairId:f.grant.pairId});
  const {id}=await f.enqueue();
  await assert.rejects(f.execute(f.claim()));
  assert.equal(f.fake.tasks.length,0);
  assert.ok(!f.db.job(id).reserved);
  assert.equal(f.db.job(id).status,'failed');
  assert.equal(f.poll().paired,false);
});

test('清理与到期　24 小时清理任务和历史后不能重放，30 天配对过期，32 天清本机元数据', async t => {
  const f=await setup(t);
  const old=await f.enqueue();
  await f.execute(f.claim());
  f.advance(DAY);
  f.db.clean(f.now());
  assert.equal(f.db.read(old.id,f.grant.pairId,f.now()),null);
  assert.ok(f.db.job(old.id));
  assert.equal(f.browse().jobs.length,0);
  f.poll();
  assert.throws(()=>f.browse('submit',old));
  assert.equal(f.read(await f.take('请求旧上下文',old.id)).status,'failed');
  f.poll();
  const expiring=await f.enqueue();
  const job=f.claim();
  f.advance(29*DAY);
  assert.ok(!match(f.grant,f.poll(),f.now()));
  assert.equal(f.browse().phase,'new');
  await assert.rejects(f.execute(job));
  assert.equal(f.db.job(expiring.id),null);
  assert.equal(f.fake.tasks.length,1);
  f.advance(2*DAY);
  f.db.clean(f.now());
  assert.equal(f.db.job(old.id),null);
});

test('额度重置　预检后窗口余量进一步缩短，预留前再次核对两种周期',async t=>{
  const f=await setup(t);
  f.fake.onMeasure=m=>{m.data.windows.push({usedPercent:1,resetsAt:f.now()/1000+353});f.advance(9000)};
  const id=await f.take();
  assert.equal(f.read(id).status,'failed');
  assert.equal(f.fake.tasks.length,0);
  assert.equal(f.db.count(f.now()),0);
  assert.match((await f.result(id)).text,/重置/);
});
test('停止　执行前检查可以被中止，不为中断的预检预留额度',async t=>{
  const f=await setup(t);
  const ctrl=new AbortController();
  let same=false;
  f.fake.onMeasure=(_,signal)=>{same=signal===ctrl.signal;ctrl.abort()};
  const {id}=await f.enqueue();
  await f.execute(f.claim(),ctrl.signal);
  assert.ok(same);
  assert.equal(f.db.job(id).status,'failed');
  assert.equal(f.fake.tasks.length,0);
  assert.equal(f.db.count(f.now()),0);
});
test('本机统计　20 次后中转与执行器均继续接单，重启保留计数，北京时间跨日清零', async t => {
  const f=await setup(t);
  f.fake.onRun=()=>({ok:false,completed:true,code:1});
  for(let i=1;i<=20;i++) {
    assert.ok(f.flow.available());
    const id=await f.take('模拟失败也占用次数 '+i);
    assert.equal(f.read(id).status,'failed');
    assert.equal(f.db.count(f.now()),i);
  }
  assert.equal(f.flow.available(),true);
  f.fake.onRun=null;
  await f.restart();
  f.poll();
  assert.equal(f.browse().ready,true);
  const extra=await f.take('模拟第 21 次申请');
  assert.equal(f.read(extra).status,'done');
  assert.equal(f.db.job(extra).reserved,true);
  assert.equal(f.fake.tasks.length,21);
  assert.equal(f.db.count(f.now()),21);
  f.advance(12*3600*1000-1);
  assert.equal(f.db.count(f.now()),21);
  assert.equal(f.flow.available(),true);
  f.advance(1);
  assert.equal(f.flow.available(),true);
  assert.equal(f.db.count(f.now()),0);
  const id=await f.take('次日第一单');
  assert.equal(f.read(id).status,'done');
  assert.equal(f.db.count(f.now()),1);
  t.diagnostic('合成时钟　当日执行器 21 次，第 21 次成功，北京时间零时后首单通过。');
});
test('开发派单　追问须携带同一项目及同一登记，跨目录、同别名重登和漏写标记均在预检前拒绝', async t=>{
 const {registerProject,unregisterProject,openProject}=await import('../worker/dev/project.mjs');
 const f=await setup(t,true);
 const scratch=mkdtempSync(join(tmpdir(),'数茧 独立测试项目-'));
 t.after(()=>rmSync(scratch,{recursive:true,force:true,maxRetries:3}));
 registerProject(f.root,'demo',scratch);
 const parent=await f.take();
 const j=f.db.job(parent);j.project='demo';j.projectGeneration=openProject(f.root,'demo').generation;
 f.db.save(j);
 for(const text of ['【项目 other】改代码','改代码','【检查 demo】只读检查']){
   if(text.includes('demo')){
     unregisterProject(f.root,'demo');registerProject(f.root,'demo',scratch);
     assert.notEqual(openProject(f.root,'demo').generation,j.projectGeneration);
   }
   f.advance(1000);
   const id=await f.take(text,parent);
   assert.equal(f.read(id).status,'failed');
   assert.match((await f.result(id)).text,/项目/);
   assert.equal(f.fake.measures,1);
   assert.equal(f.fake.tasks.length,1);
 }
});
