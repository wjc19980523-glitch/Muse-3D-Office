// 全部使用虚构的密钥、密文和时钟。并发测试只打开本次创建的临时 SQLite。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {Worker} from 'node:worker_threads';
import {once} from 'node:events';
import {request} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createStore,Refusal} from '../relay/round.mjs';
import {createRelay} from '../relay/server.mjs';

const key=()=>createECDH('prime256v1').generateKeys().toString('base64url');
const opaque=()=>randomBytes(48).toString('base64url');
const start=Date.UTC(2026,11,27),day=86400000;
const buddy={target:'workbuddy'};
const reject=(fn,status)=>assert.throws(fn,e=>e instanceof Refusal&&e.status===status);
const noTarget=item=>assert.equal(Object.hasOwn(item,'target'),false,'旧版 Codex 响应不能新增员工字段');
const allReady='ready,ready,ready,ready';

function setup(t,{persistent=false,manual=false,seed}={}){
  const root=persistent?mkdtempSync(join(tmpdir(),'团队路由测试-')):null;
  const path=root?join(root,'模拟.sqlite'):':memory:';
  let now=start,db,owner=seed?opaque():null;
  const workerKey=key(),clientKey=key(),pairId=randomUUID();
  t.after(()=>{db?.close();if(root)rmSync(root,{recursive:true,force:true,maxRetries:4})});
  const open=()=>createStore(path,()=>now);
  if(seed)seed(path,{workerKey,clientKey,pairId,owner});
  db=open();
  const work=(action,data={})=>db.worker(action,{workerKey,...data});
  const poll=(ready=true,workbuddy)=>work('poll',{ready,...(workbuddy===undefined?{}:{workbuddy})});
  const visit=(session,action='state',body={},replacement=opaque())=>db.browser(action,body,session,replacement);
  const browser=(action='state',body={})=>{
    const next=opaque(),reply=visit(owner,action,body,next);
    if(reply.renew)owner=next;
    return reply.state;
  };
  const task=(target={})=>({pairId,id:randomUUID(),box:opaque(),...target});
  const submit=request=>browser('submit',request);
  const read=id=>browser('read',{id}).detail;
  const claim=()=>work('claim',{pairId});
  const finish=(id,result=opaque())=>work('finish',{pairId,id,status:'done',result});
  function pair(){
    const before=browser();
    assert.equal(before.phase,'new');assert.ok(!Object.hasOwn(before,'workbuddy'));
    const pending=browser('pair',{pairId,clientKey});
    assert.equal(pending.phase,'pending');assert.ok(!Object.hasOwn(pending,'workbuddy'));
    work('approve',{pairId,clientKey});
    const after=browser();
    assert.equal(after.phase,'paired');
    return after;
  }
  if(!seed&&!manual){poll(true,'ready');pair()}
  return {path,workerKey,pairId,work,poll,browser,visit,task,submit,read,claim,finish,pair,
    session:()=>owner,advance:ms=>{now+=ms},restart(){db.close();db=open()}};
}

// 以下比较整个访客对象。即使新增字段的值是 undefined，也不能把私有属性给访客。
function observe(f){
  const guest=opaque();
  f.visit(null,'state',{},guest);
  return (muse,codex,workbuddy,online=true)=>{
    const presence={muse,codex,workbuddy};
    const visible=f.visit(guest).state;
    assert.deepEqual(visible,{phase:'occupied',online,presence});
    const owner=f.browser();
    assert.equal(owner.phase,'paired');
    assert.equal(owner.online,online);
    assert.deepEqual(owner.presence,presence);
    return visible;
  };
}

test('公开状态　新访客、配对申请、原浏览器、其他浏览器与撤销后的状态完整切换',t=>{
  const f=setup(t,{manual:true}),clientKey=key();
  const absent={muse:'unpaired',codex:'offline',workbuddy:'offline'};
  assert.deepEqual(f.browser().presence,absent);
  f.poll(true,'test');
  const available={muse:'unpaired',codex:'idle',workbuddy:'idle'};
  assert.deepEqual(f.browser().presence,available);
  const pending=f.browser('pair',{pairId:f.pairId,clientKey});
  assert.equal(pending.phase,'pending');
  assert.deepEqual(pending.presence,available);
  assert.ok(!Object.hasOwn(pending,'workbuddy'));
  const other=opaque();
  assert.deepEqual(f.visit(null,'state',{},other).state.presence,available);
  f.work('approve',{pairId:f.pairId,clientKey});
  const paired={...available,muse:'paired'};
  assert.deepEqual(f.visit(other).state,{phase:'occupied',online:true,presence:paired});
  const owner=f.browser();
  assert.deepEqual(owner.presence,paired);assert.equal(owner.workbuddy,'test');
  const task=f.task(buddy);
  const submitted=f.submit(task);
  assert.deepEqual(submitted.presence,{...paired,muse:'dispatching',workbuddy:'queued'});
  assert.deepEqual(f.browser('read',{id:task.id}).presence,submitted.presence);
  const revoked=f.browser('revoke',{pairId:f.pairId});
  assert.equal(revoked.phase,'new');assert.deepEqual(revoked.presence,absent);
  const after=f.visit(other).state;
  assert.equal(after.phase,'new');assert.deepEqual(after.presence,absent);
  assert.ok(!after.jobs&&!after.detail&&!after.pairId);
});

test('公开状态　只报告可用性，不暴露员工授权类型、登录设置和总队列余量',t=>{
  const f=setup(t),check=observe(f);
  for(const [reported,visible] of [['setup','paused'],['paused','paused'],['test','idle'],
                                   ['ready','idle'],['offline','offline'],[undefined,'offline']]){
    for(const ready of [true,false]){
      f.poll(ready,reported);
      check('paired',ready?'idle':'paused',visible);
    }
  }
  f.poll(true,'ready');
  f.submit(f.task(buddy));
  const single=check('dispatching','idle','queued');
  for(let n=2;n<=5;n++){
    f.submit(f.task(buddy));
    assert.deepEqual(check('dispatching','idle','queued'),single);
  }
  assert.equal(f.browser().ready,false,'原浏览器仍然能看到不可再提交');
});

for(const actor of ['codex','workbuddy']){
  test('公开状态　'+actor+' 同时有运行与排队任务，心跳失效优先，其次运行再排队',t=>{
    const f=setup(t),check=observe(f);
    const selected=actor==='workbuddy'?buddy:{},other=actor==='workbuddy'?{}:buddy;
    const first=f.task(selected),second=f.task(selected),parallel=f.task(other);
    const expect=(self,peer)=>actor==='codex'?check('dispatching',self,peer):check('dispatching',peer,self);
    f.submit(first);f.submit(second);expect('queued','idle');
    f.submit(parallel);expect('queued','queued');
    assert.equal(f.claim().claim.id,first.id);expect('running','queued');
    f.poll(false,'offline');
    expect('running','queued');
    f.advance(19999);expect('running','queued');
    f.advance(1);check('dispatching','offline','offline',false);
    f.poll(false,'paused');expect('running','queued');
    f.work('finish',{pairId:f.pairId,id:first.id,status:'failed',result:''});
    const queued=expect('queued','queued');
    f.browser('ack',{id:first.id});assert.deepEqual(expect('queued','queued'),queued);
    f.browser('cancel',{id:second.id});expect('paused','queued');
    f.poll(true,'ready');
    assert.equal(f.claim().claim.id,parallel.id);expect('idle','running');
    f.work('finish',{pairId:f.pairId,id:parallel.id,status:'uncertain',result:''});
    const idle=check('paired','idle','idle');
    f.browser('ack',{id:parallel.id});assert.deepEqual(check('paired','idle','idle'),idle);
    assert.deepEqual(f.browser().jobs.map(j=>j.status),['uncertain','cancelled','failed']);
  });
}

test('公开状态　看门狗、停止和配对到期后仅保留当前可用性',t=>{
  const f=setup(t),check=observe(f),request=f.task(buddy);
  f.submit(request);f.claim();check('dispatching','idle','running');
  f.advance(12*60000);f.poll(true,'ready');
  assert.equal(f.read(request.id).status,'uncertain');
  check('paired','idle','idle');
  f.submit(f.task());f.claim();f.submit(f.task(buddy));
  f.work('stop');check('paired','offline','offline',false);
  f.poll(false,'setup');check('paired','paused','paused');
  f.advance(30*day);
  const expired=f.browser();
  assert.equal(expired.phase,'new');
  assert.deepEqual(expired.presence,{muse:'unpaired',codex:'offline',workbuddy:'offline'});
});

test('团队路由　未配对、待核对、旁观访客均不可获知 WorkBuddy 私有授权状态或任务',t=>{
  const f=setup(t,{manual:true});
  assert.ok(!Object.hasOwn(f.poll(true,'test'),'workbuddy'));
  assert.equal(f.pair().workbuddy,'test');
  const request=f.task(buddy);f.submit(request);
  const visitor=opaque();
  const {state}=f.visit(null,'state',{},visitor);
  assert.equal(state.phase,'occupied');
  for(const name of ['workbuddy','jobs','detail','pairId','target'])assert.ok(!Object.hasOwn(state,name));
  assert.ok(!JSON.stringify(state).includes(request.id));
  for(const [action,data] of [['submit',f.task(buddy)],['read',{id:request.id}],['cancel',{id:request.id}],
                              ['ack',{id:request.id}],['revoke',{pairId:f.pairId}]]){
    reject(()=>f.visit(visitor,action,data),403);
  }
  assert.equal(f.read(request.id).target,'workbuddy');
  assert.equal(f.read(request.id).status,'queued');
});

test('团队路由　旧心跳不保留员工就绪状态，非法枚举或多余字段不改变有效心跳',t=>{
  const f=setup(t);
  for(const value of ['setup','offline','paused','test','ready']){
    f.poll(false,value);
    assert.equal(f.browser().workbuddy,value);
    assert.equal(f.browser().ready,false);
  }
  for(const workbuddy of [null,undefined,false,true,0,{},'','Ready','codex','workbuddy','busy']){
    reject(()=>f.work('poll',{ready:true,workbuddy}),400);
  }
  reject(()=>f.work('poll',{ready:'yes',workbuddy:'paused'}),400);
  reject(()=>f.work('poll',{ready:true,workbuddy:'paused',other:true}),400);
  assert.equal(f.browser().workbuddy,'ready');assert.equal(f.browser().ready,false);
  f.poll(true);
  assert.ok(!Object.hasOwn(f.browser(),'workbuddy'));
  reject(()=>f.submit(f.task(buddy)),409);
  const old=f.task();f.submit(old);
  noTarget(f.read(old.id));noTarget(f.claim().claim);
});

test('团队路由　提交、读取、领取的员工不可伪造，跨员工重放相同密文仍须拒绝',t=>{
  const f=setup(t);
  for(const target of [null,undefined,false,true,0,{},'','codex','WorkBuddy','workbuddy ','other']){
    reject(()=>f.submit(f.task({target})),400);
  }
  const old=f.task(),team=f.task(buddy);
  reject(()=>f.submit({...team,employee:'workbuddy'}),400);
  reject(()=>f.submit({...team,pairId:randomUUID()}),403);
  assert.equal(f.browser().jobs.length,0);
  for(const task of [old,team]){
    f.submit(task);f.submit({...task});
    reject(()=>f.submit({...task,box:opaque()}),409);
    reject(()=>f.browser('read',{id:task.id,...buddy}),400);
  }
  reject(()=>f.submit({...old,...buddy}),409);
  reject(()=>f.submit({pairId:f.pairId,id:team.id,box:team.box}),409);
  reject(()=>f.work('claim',{pairId:f.pairId,...buddy}),400);
  reject(()=>f.work('claim',{pairId:randomUUID()}),403);
  assert.equal(f.browser().jobs.length,2);
  noTarget(f.browser().jobs.find(j=>j.id===old.id));
  assert.equal(f.browser().jobs.find(j=>j.id===team.id).target,'workbuddy');
  for(const task of [old,team]){
    const {claim,runningId}=f.claim();
    assert.equal(runningId,task.id);
    assert.deepEqual(claim,{id:task.id,box:task.box,createdAt:new Date(start).toISOString(),...(task.target?buddy:{})});
    assert.equal(f.claim().claim,undefined);
    const result=opaque();
    f.finish(task.id,result);
    const detail=f.read(task.id);
    assert.equal(detail.result,result);assert.equal(detail.box,task.box);
    if(task.target)assert.equal(detail.target,'workbuddy');else noTarget(detail);
    f.browser('ack',{id:task.id});assert.ok(f.read(task.id).ackAt);
  }
  assert.equal(f.claim().claim,undefined);
});

for(const state of ['setup','offline','paused',undefined]){
  test('团队路由　WorkBuddy 变为 '+(state??'旧版未声明')+' 后不得领取其积压任务，Codex 可继续',t=>{
    const f=setup(t),team=f.task(buddy),old=f.task();
    f.submit(team);f.poll(true,state);
    reject(()=>f.submit(f.task(buddy)),409);
    f.submit(old);
    const {claim}=f.claim();
    assert.equal(claim?.id,old.id);noTarget(claim);
    f.finish(old.id);
    assert.equal(f.claim().claim,undefined);
    assert.equal(f.read(team.id).status,'queued');
    f.poll(false,'ready');
    assert.equal(f.claim().claim.id,team.id);
  });
}

test('团队路由　Codex 不可接单时只取 WorkBuddy，恢复后按入队顺序继续',t=>{
  const f=setup(t),a=f.task(),b=f.task(buddy),c=f.task(buddy);
  f.submit(a);f.poll(false,'ready');
  reject(()=>f.submit(f.task()),409);
  f.submit(b);f.submit(c);
  assert.equal(f.claim().claim.id,b.id);
  f.poll(true,'ready');assert.equal(f.claim().claim,undefined);
  f.finish(b.id);assert.equal(f.claim().claim.id,a.id);
  f.finish(a.id);assert.equal(f.claim().claim.id,c.id);
  f.finish(c.id);assert.equal(f.poll(true,'ready').activeCount,0);
});

test('团队路由　两位员工共享五单容量，队列满仍可领取，停止后保留原员工及状态',t=>{
  const f=setup(t),tasks=[f.task(buddy),f.task(),f.task(),f.task(buddy),f.task()];
  for(const request of tasks)f.submit(request);
  assert.equal(f.poll(true,'ready').activeCount,5);
  assert.equal(f.browser().ready,false);assert.equal(f.browser().workbuddy,'paused');
  for(const request of [f.task(),f.task(buddy)])reject(()=>f.submit(request),409);
  assert.equal(f.claim().claim.id,tasks[0].id);
  f.browser('cancel',{id:tasks[4].id});
  assert.equal(f.browser().ready,true);assert.equal(f.browser().workbuddy,'ready');
  f.work('stop');
  assert.equal(f.browser().online,false);
  assert.equal(f.read(tasks[0].id).status,'uncertain');
  assert.equal(f.read(tasks[3].id).status,'cancelled');
  assert.equal(f.read(tasks[3].id).target,'workbuddy');
});

test('团队路由　心跳过期后禁止两边派单和领取，任务到期清理后不能换员工复用编号',t=>{
  const f=setup(t),request=f.task(buddy);
  f.submit(request);f.advance(20000);
  assert.equal(f.browser().online,false);assert.equal(f.browser().workbuddy,'offline');
  for(const request of [f.task(),f.task(buddy)])reject(()=>f.submit(request),409);
  reject(f.claim,409);
  f.poll(true,'ready');assert.equal(f.claim().claim.id,request.id);
  f.advance(12*60000);assert.equal(f.read(request.id).status,'uncertain');
  f.advance(day);f.poll(true,'ready');
  reject(()=>f.read(request.id),404);
  reject(()=>f.submit({id:request.id,pairId:f.pairId,box:request.box}),410);
});

// 两条真实线程用独立连接打开同一临时库，均就绪后才让它们竞争同一事务。
async function race(f,requests){
  const gate=new SharedArrayBuffer(4),flag=new Int32Array(gate);
  const code=[
    "import {parentPort,workerData as w} from 'node:worker_threads';",
    "const {createStore}=await import(w.module);",
    "const db=createStore(w.path,()=>w.now);",
    "parentPort.postMessage('ready');",
    "if(Atomics.wait(new Int32Array(w.gate),0,0,10000)==='timed-out')throw Error('gate timeout');",
    "try{parentPort.postMessage({value:db[w.kind](...w.args)})}",
    "catch(e){if(!e.status)throw e;parentPort.postMessage({status:e.status})}",
    "finally{db.close()}"
  ].join('\n');
  const workers=requests.map(({kind,args})=>new Worker(new URL('data:text/javascript,'+encodeURIComponent(code)),
    {workerData:{module:new URL('../relay/round.mjs',import.meta.url).href,path:f.path,now:start,gate,kind,args}}));
  try{
    await Promise.all(workers.map(async w=>assert.deepEqual(await once(w,'message'),['ready'])));
    const results=workers.map(w=>once(w,'message'));
    Atomics.store(flag,0,1);Atomics.notify(flag,0);
    return (await Promise.all(results)).flat();
  }finally{await Promise.all(workers.map(w=>w.terminate()))}
}

test('团队路由　测试模式两个同时提交只进一单，两次并发领取只发一份密文',async t=>{
  const f=setup(t,{persistent:true});
  f.poll(true,'test');
  const submissions=[f.task(buddy),f.task(buddy)];
  const submitted=await race(f,submissions.map(task=>({kind:'browser',args:['submit',task,f.session(),opaque()]})));
  assert.equal(submitted.filter(r=>r.status===409).length,1);
  assert.equal(submitted.filter(r=>r.value).length,1);
  const accepted=submissions.find(x=>x.id===f.browser().jobs[0].id);
  assert.ok(accepted);f.submit(accepted);
  assert.equal(f.browser().jobs.length,1);
  const old=f.task();f.submit(old);
  const args=['claim',{workerKey:f.workerKey,pairId:f.pairId}];
  const claimed=await race(f,[{kind:'worker',args},{kind:'worker',args}]);
  assert.equal(claimed.filter(r=>r.value?.claim).length,1);
  assert.ok(claimed.every(r=>r.value?.runningId===accepted.id));
  assert.equal(claimed.find(r=>r.value.claim).value.claim.box,accepted.box);
  reject(()=>f.submit(f.task(buddy)),409);
  f.finish(accepted.id);assert.equal(f.claim().claim.id,old.id);
});

test('员工心跳　严格核对四个状态与协作前提，非法心跳不能改变能力或延长在线时间',t=>{
  const f=setup(t);
  const poll=(crew,ready=true,workbuddy='ready')=>f.work('poll',{ready,workbuddy,crew});
  poll('ready,setup,ready,setup');
  const initial=f.browser();
  assert.equal(initial.gpt,'ready');assert.equal(initial.team,'ready');
  assert.equal(initial.gemini,'setup');assert.equal(initial.teamplus,'setup');
  assert.equal(initial.presence.gemini,'setup');
  f.advance(15000);
  for(const crew of [true,[],null,'','ready,setup,ready','ready,setup,ready,setup,',
    'ready,test,ready,ready','ready,Setup,ready,ready','ready,ready, ready,ready']){
    reject(()=>poll(crew),400);
    reject(()=>f.work('claim',{pairId:f.pairId,crew}),400);
  }
  reject(()=>f.work('poll',{ready:true,crew:allReady}),400);
  reject(()=>f.work('poll',{ready:true,workbuddy:'ready',stage:randomUUID()+'|gpt'}),400);
  assert.deepEqual(f.browser(),initial);
  f.advance(5000);
  assert.equal(f.browser().gpt,'offline');assert.equal(f.browser().presence.gpt,'offline');
  for(const args of [[allReady,false],[allReady,true,'test'],[allReady,true,'offline'],
    ['setup,ready,ready,ready'],['paused,ready,ready,ready'],['offline,ready,ready,ready']]){
    poll(...args);
    for(const target of ['team','teamplus']){
      assert.equal(f.browser()[target],'paused');
      reject(()=>f.submit(f.task({target})),409);
    }
  }
  poll('ready,offline,ready,ready');
  assert.equal(f.browser().team,'ready');
  assert.equal(f.browser().teamplus,'paused');
  reject(()=>f.submit(f.task({target:'teamplus'})),409);
  const job=f.task({target:'team'});
  f.submit(job);
  assert.equal(f.browser().presence.gemini,'offline');
  poll(allReady,true,'test');
  assert.equal(f.work('claim',{pairId:f.pairId,crew:allReady}).claim,undefined);
  poll(allReady);
  assert.equal(f.work('claim',{pairId:f.pairId,crew:allReady}).claim.id,job.id);
  reject(()=>f.work('poll',{ready:true,workbuddy:'ready',crew:allReady,stage:job.id+'|gemini'}),400);
  f.work('poll',{ready:true,workbuddy:'ready',crew:allReady,stage:job.id+'|workbuddy'});
  assert.equal(f.read(job.id).stage,'workbuddy');
  f.work('poll',{ready:false,workbuddy:'offline',crew:'paused,paused,paused,paused'});
  assert.equal(f.read(job.id).stage,'workbuddy');
});

test('独立路由　直接派 GPT、Gemini 不依赖 Codex 或 WorkBuddy，旧版不会误领，跨目标重试被拒',t=>{
  const f=setup(t), pairId=f.pairId,crew='ready,ready,paused,paused';
  const gpt=f.task({target:'gpt'}),gemini=f.task({target:'gemini'}),legacy=f.task();
  f.work('poll',{ready:false,workbuddy:'setup',crew});
  for(const job of [gpt,gemini]) {
    f.submit(job);f.submit(job);
    assert.equal(f.read(job.id).target,job.target);
    reject(()=>f.submit({...job,target:'team'}),409);
    reject(()=>f.submit({id:job.id,pairId,box:job.box}),409);
  }
  reject(()=>f.work('claim',{pairId,crew:allReady}),409);
  reject(()=>f.submit(legacy),409);
  f.poll(true,'ready');
  assert.ok(!Object.hasOwn(f.browser(),'gpt'));
  assert.ok(!Object.hasOwn(f.browser().presence,'gemini'));
  assert.equal(f.claim().claim,undefined);
  reject(()=>f.work('claim',{pairId,crew}),409);
  f.submit(legacy);
  assert.equal(f.claim().claim.id,legacy.id);f.finish(legacy.id);
  const now='paused,ready,paused,paused';
  f.work('poll',{ready:false,workbuddy:'offline',crew:now});
  assert.equal(f.work('claim',{pairId,crew:now}).claim.id,gemini.id);
  reject(()=>f.work('poll',{ready:true,workbuddy:'ready',crew,stage:gemini.id+'|gemini'}),409);
  f.finish(gemini.id);
  f.work('poll',{ready:false,workbuddy:'offline',crew});
  assert.equal(f.work('claim',{pairId,crew}).claim.id,gpt.id);
  assert.equal(f.read(gpt.id).stage,undefined);
  f.finish(gpt.id);
});

test('协作并发　五单容量下两连接竞争只领取一份，旧版并发不能取到新目标',async t=>{
  const f=setup(t,{persistent:true});
  const jobs=['team','teamplus','gpt','gemini','team'].map(target=>f.task({target}));
  f.work('poll',{ready:true,workbuddy:'ready',crew:allReady});
  for(const j of jobs)f.submit(j);
  reject(()=>f.submit(f.task({target:'teamplus'})),409);
  const {workerKey,pairId}=f;
  const claim=request=>({kind:'worker',args:['claim',{workerKey,pairId,...request}]});
  const modern=claim({crew:allReady});
  const results=await race(f,[modern,modern,claim({})]);
  assert.equal(results[2].value?.claim,undefined);
  assert.deepEqual(results.flatMap(r=>r.value?.claim?[r.value.claim.id]:[]),[jobs[0].id]);
  assert.equal(f.read(jobs[0].id).stage,'gpt');
  f.work('stop');
  assert.equal(f.read(jobs[0].id).status,'uncertain');
  assert.ok(jobs.slice(1).every(j=>f.read(j.id).status==='cancelled'));
});

test('协作时限　协作单 25 分钟，独立单 12 分钟，不因阶段更新延期，过期仍防重放',t=>{
  const f=setup(t,{persistent:true}),pairId=f.pairId;
  const heartbeat={ready:true,workbuddy:'ready',crew:allReady};
  const jobs=[];
  for(const target of ['team','teamplus','gpt','gemini']){
    f.work('poll',heartbeat);
    const job=f.task({target});
    jobs.push(job);f.submit(job);
    assert.equal(f.work('claim',{pairId,crew:allReady}).claim.id,job.id);
    const group=target.startsWith('team');
    f.advance((group?25:12)*60000-1);
    if(group)f.work('poll',{...heartbeat,stage:job.id+'|codex'});
    assert.equal(f.read(job.id).status,'running');
    f.advance(1);
    assert.equal(f.read(job.id).status,'uncertain');
    reject(()=>f.finish(job.id),409);
  }
  f.advance(day);
  f.work('poll',heartbeat);
  for(const j of jobs)reject(()=>f.submit({...j,target:'workbuddy'}),410);
  function count(table){
    const db=new DatabaseSync(f.path,{readOnly:true});
    try{return db.prepare('SELECT count(*) n FROM '+table).get().n}
    finally{db.close()}
  }
  assert.equal(count('crew_targets'),0);
  assert.equal(count('used_ids'),jobs.length);
  f.submit(f.task({target:'teamplus'}));
  assert.equal(count('crew_targets'),1);
  f.work('revoke');
  assert.equal(count('crew_targets'),0);
});

test('v3.6 升级　原 WorkBuddy 表、配对、回执及已过期防重编号保留，协作另表保存',t=>{
  const id=randomUUID(),retired=randomUUID(),box=opaque(),result=opaque(),path=opaque();
  const ddl="CREATE TABLE team_targets(id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,target TEXT NOT NULL CHECK(target='workbuddy'))";
  const f=setup(t,{persistent:true,seed(filename,{workerKey,clientKey,pairId,owner}){
    const db=new DatabaseSync(filename);
    const until=start+day;
    try {
      db.exec(`CREATE TABLE dispatch(k INTEGER PRIMARY KEY,data TEXT NOT NULL);
        CREATE TABLE visitors(digest TEXT PRIMARY KEY,expires INTEGER NOT NULL);
        CREATE TABLE used_ids(id TEXT PRIMARY KEY);
        CREATE TABLE jobs(seq INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,grant_id TEXT NOT NULL,status TEXT NOT NULL,
          created INTEGER NOT NULL,started INTEGER,ended INTEGER,acked INTEGER,box TEXT NOT NULL,result TEXT);
        CREATE TABLE job_paths(id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,grant_id TEXT NOT NULL,path_box TEXT NOT NULL);
        ${ddl}`);
      db.prepare('INSERT INTO dispatch VALUES(1,?)').run(JSON.stringify({workerKey,ready:true,seen:start,
        pending:[],workbuddy:'ready',owner:{digest:owner,clientKey,pairId,until,rotate:false}}));
      db.prepare('INSERT INTO visitors VALUES(?,?)').run(owner,until);
      db.prepare('INSERT INTO used_ids VALUES(?),(?)').run(id,retired);
      db.prepare("INSERT INTO jobs VALUES(1,?,?,'done',?,?,?,?,?,?)")
        .run(id,pairId,start-5000,start-4000,start-3000,start-2000,box,result);
      db.prepare("INSERT INTO team_targets VALUES(?,'workbuddy')").run(id);
      db.prepare('INSERT INTO job_paths VALUES(?,?,?)').run(id,pairId,path);
    }finally{db.close()}
  }});
  const original=f.read(id);
  assert.equal(original.target,'workbuddy');assert.equal(original.box,box);
  assert.equal(original.result,result);assert.equal(original.pathBox,path);
  assert.equal(original.ackAt,new Date(start-2000).toISOString());
  const poll=f.work('poll',{ready:true,workbuddy:'ready',crew:allReady});
  assert.deepEqual(poll.acknowledged,[{id,ackAt:original.ackAt}]);
  reject(()=>f.submit(f.task({id:retired,target:'team'})),410);
  const task=f.task({target:'teamplus'});
  f.submit(task);f.restart();
  assert.deepEqual(f.read(id),original);
  assert.equal(f.read(task.id).target,'teamplus');
  const db=new DatabaseSync(f.path,{readOnly:true});
  try {
    assert.equal(db.prepare("SELECT sql FROM sqlite_master WHERE name='team_targets'").get().sql,ddl);
    assert.equal(db.prepare('SELECT id FROM team_targets').get().id,id);
    assert.equal(db.prepare('SELECT id FROM crew_targets').get().id,task.id);
  } finally { db.close() }
});

test('团队路由　v3 旧库增量迁移保留授权、密文、路径和已读，重开后识别新旧任务',t=>{
  const first=randomUUID(),second=randomUUID(),box=opaque(),result=opaque(),pathBox=opaque();
  function seed(path,{workerKey,clientKey,pairId,owner}){
    const db=new DatabaseSync(path);
    try{
      db.exec([
        'CREATE TABLE dispatch(k INTEGER PRIMARY KEY,data TEXT NOT NULL)',
        'CREATE TABLE visitors(digest TEXT PRIMARY KEY,expires INTEGER NOT NULL)',
        'CREATE TABLE used_ids(id TEXT PRIMARY KEY)',
        'CREATE TABLE jobs(seq INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,grant_id TEXT NOT NULL,status TEXT NOT NULL,created INTEGER NOT NULL,started INTEGER,ended INTEGER,acked INTEGER,box TEXT NOT NULL,result TEXT)',
        'CREATE TABLE job_paths(id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,grant_id TEXT NOT NULL,path_box TEXT NOT NULL)'
      ].join(';'));
      const until=start+30*day;
      db.prepare('INSERT INTO dispatch VALUES(1,?)').run(JSON.stringify({workerKey,ready:true,seen:start,pending:[],
        owner:{digest:owner,clientKey,pairId,until,rotate:false}}));
      db.prepare('INSERT INTO visitors VALUES(?,?)').run(owner,until);
      for(const id of [first,second])db.prepare('INSERT INTO used_ids VALUES(?)').run(id);
      db.prepare('INSERT INTO jobs VALUES(1,?,?,?,?,?,?,?,?,?)').run(first,pairId,'done',start-5000,start-4000,start-3000,start-2000,box,result);
      db.prepare('INSERT INTO jobs VALUES(2,?,?,?,?,NULL,NULL,NULL,?,NULL)').run(second,pairId,'queued',start,opaque());
      db.prepare('INSERT INTO job_paths VALUES(?,?,?)').run(first,pairId,pathBox);
    }finally{db.close()}
  }
  const f=setup(t,{persistent:true,seed});
  const old=f.read(first);
  assert.equal(old.box,box);assert.equal(old.result,result);assert.equal(old.pathBox,pathBox);
  assert.equal(old.ackAt,new Date(start-2000).toISOString());noTarget(old);
  f.poll(true,'ready');
  const team=f.task(buddy);f.submit(team);f.restart();
  assert.equal(f.browser().pairId,f.pairId);assert.deepEqual(f.read(first),old);
  assert.equal(f.read(team.id).target,'workbuddy');
  const next=f.claim().claim;assert.equal(next.id,second);noTarget(next);
  f.finish(second);assert.equal(f.claim().claim.id,team.id);f.finish(team.id);
  f.work('revoke');f.restart();
  assert.equal(f.browser().phase,'new');
  const db=new DatabaseSync(f.path,{readOnly:true});
  try{assert.equal(db.prepare('SELECT COUNT(*) n FROM team_targets').get().n,0)}
  finally{db.close()}
});

// 只连接本测试进程的随机回环端口。使用原始 HTTP 客户端，永远不跟随 Location。
async function callback(t){
  const host='team.example.test';
  const server=createRelay({url:'https://'+host+'/',secret:opaque(),dbPath:':memory:',now:()=>start});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return (params,method='GET',extra={})=>new Promise((resolve,reject)=>{
    const path='/workbuddy/callback?'+new URLSearchParams(params);
    const req=request({host:'127.0.0.1',port:server.address().port,agent:false,method,path,
      headers:{Host:host,'X-Forwarded-Proto':'https',...extra}},res=>{
      let body='';
      res.setEncoding('utf8');
      res.on('data',chunk=>body+=chunk);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body}));
      res.on('error',reject);
    });
    req.on('error',reject);
    req.setTimeout(3000,()=>req.destroy(Error('回环请求超时')));
    req.end();
  });
}

test('WorkBuddy 回调　仅将合规授权码与状态用 303 交给固定 Windows 回环端口',async t=>{
  const send=await callback(t);
  for(const code of ['a','Mock._~-0123','X'.repeat(2048)]){
    const state=randomBytes(32).toString('base64url');
    const response=await send({state,code},'GET',{'X-Forwarded-Host':'elsewhere.example.test'});
    assert.equal(response.status,303);
    assert.equal(response.headers.location,'http://127.0.0.1:26746/callback?'+new URLSearchParams({code,state}));
    assert.equal(response.headers['referrer-policy'],'no-referrer');
    assert.match(response.headers['cache-control'],/no-store/);
    assert.equal(response.headers['set-cookie'],undefined);
    assert.equal(response.body,'');
  }
});

test('WorkBuddy 回调　拒绝额外重定向地址、重复字段、非法状态与授权码，错误响应不回显参数',async t=>{
  const send=await callback(t),state=randomBytes(32).toString('base64url'),code='FIXTURE-DO-NOT-ECHO';
  const foreign='https://elsewhere.example.test/';
  for(const query of [
    {state,code,redirect_uri:foreign},{state,code,next:foreign},
    [['state',state],['code',code],['code','different']],
    [['state',state],['state',state],['code',code]],
    {state},{code},{state:state.slice(1),code},{state:state+'a',code},{state:state.slice(1)+'!',code},
    {state,code:''},{state,code:'b'.repeat(2049)},{state,code:foreign},{state,code:code+'\r\n'}
  ]){
    const reply=await send(query);
    assert.equal(reply.status,400);
    assert.equal(reply.headers.location,undefined);
    assert.equal(reply.headers['set-cookie'],undefined);
    assert.equal(reply.headers['referrer-policy'],'no-referrer');
    assert.match(reply.headers['cache-control'],/no-store/);
    assert.ok(!reply.body.includes(code)&&!reply.body.includes(state)&&!reply.body.includes(foreign));
  }
});

test('WorkBuddy 回调　拒绝不符的代理来源和非 GET 请求，并对过密请求限速',async t=>{
  const send=await callback(t),params={state:randomBytes(32).toString('base64url'),code:'stub'};
  for(const [method,headers] of [['POST',{}],['HEAD',{}],['GET',{Host:'other.example.test'}],
                                 ['GET',{'X-Forwarded-Proto':'http'}]]){
    const r=await send(params,method,headers);
    assert.ok(r.status>=400&&r.status<500);
    assert.equal(r.headers.location,undefined);
  }
  for(let i=0;i<15;i++)assert.equal((await send(params)).status,303);
  const limited=await send(params);
  assert.equal(limited.status,429);assert.equal(limited.headers.location,undefined);
});
