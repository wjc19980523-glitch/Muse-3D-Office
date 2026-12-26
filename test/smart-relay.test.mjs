// 仅在内存或独立临时目录中执行。测试密钥、时钟、密文均为合成值。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createStore,Refusal} from '../relay/round.mjs';

const key=()=>createECDH('prime256v1').generateKeys().toString('base64url');
const box=()=>randomBytes(42).toString('base64url');
const legacy='ready,ready,ready,ready',full=legacy+',v38',short=legacy+',v38s';
const routes={
  smartg:['gpt'],smartm:['gemini'],smartc:['codex'],smartb:['workbuddy'],
  smartgm:['gpt','gemini'],smartgc:['gpt','codex'],smartmb:['gemini','workbuddy'],
  smartgb:['gpt','workbuddy'],smartgmb:['gpt','gemini','workbuddy'],
  smartmcb:['gemini','codex','workbuddy'],smartgcb:['gpt','codex','workbuddy'],
  smartgmcb:['gpt','gemini','codex','workbuddy']
};
const all=Object.keys(routes);
const reject=(fn,status)=>assert.throws(fn,e=>e instanceof Refusal&&e.status===status);
const missing=(obj,key)=>assert.equal(Object.hasOwn(obj,key),false,key+' 不应出现');

function setup(t,{disk=false,crew=full}={}){
  const root=disk?mkdtempSync(join(tmpdir(),'sj-smart-mock-')):null;
  const file=disk?join(root,'test.sqlite'):':memory:';
  let now=Date.UTC(2031,2,2),owner,guest,db;
  const open=()=>createStore(file,()=>now);
  t.after(()=>{db?.close();if(root)rmSync(root,{recursive:true,force:true,maxRetries:3})});
  db=open();
  const workerKey=key(),clientKey=key(),pairId=randomUUID();
  const worker=(op,body={})=>db.worker(op,{workerKey,...body});
  const poll=(fields={})=>worker('poll',{ready:true,workbuddy:'ready',crew,...fields});
  const browser=(op='state',body={})=>{
    const next=box(),res=db.browser(op,body,owner,next);
    if(res.renew)owner=next;
    return res.state;
  };
  const visitor=(op='state',body={})=>{
    const next=box(),res=db.browser(op,body,guest,next);
    if(res.renew)guest=next;
    return res.state;
  };
  const packet=target=>({id:randomUUID(),pairId,box:box(),target});
  const submit=job=>browser('submit',job);
  const read=id=>browser('read',{id}).detail;
  const claim=(value=crew)=>worker('claim',{pairId,crew:value});
  const stage=(id,employee,value=crew)=>poll({stage:id+'|'+employee,crew:value});
  const finish=(id,status='done',result=box())=>worker('finish',{pairId,id,status,result});
  poll();browser();browser('pair',{pairId,clientKey});
  worker('approve',{pairId,clientKey});
  assert.equal(browser().phase,'paired');
  return {file,pairId,worker,browser,visitor,poll,packet,submit,read,claim,stage,finish,
    advance:ms=>{now+=ms},reopen(){db.close();db=open()}};
}

test('十二条智能路线均为单一订单，逐步交接，公开进度不含任务号、时间、密文、额度或标题',t=>{
  const f=setup(t);
  assert.deepEqual(f.browser().smart,all);
  for(const [target,members] of Object.entries(routes)){
    const packet=f.packet(target),{id}=packet;
    const queued=f.submit(packet);
    missing(queued,'progress');missing(queued.jobs[0],'progress');missing(queued.jobs[0],'stage');
    assert.equal(f.submit(packet).jobs.filter(row=>row.id===id).length,1);
    reject(()=>f.submit({...packet,target:target==='smartb'?'smartg':'smartb'}),409);
    missing(f.visitor(),'progress');
    reject(()=>f.visitor('read',{id}),403);
    const {claim,runningId}=f.claim();
    assert.equal(runningId,id);
    assert.deepEqual(claim,{id,target,box:packet.box,createdAt:queued.jobs[0].createdAt});
    assert.equal(f.claim().claim,undefined);
    for(const [i,stage] of members.entries()){
      const progress={members,stage,completed:i};
      if(i>0)f.stage(id,stage);
      const before=f.read(id);
      assert.deepEqual(before.progress,progress);
      assert.equal(before.stage,stage);
      assert.equal(f.stage(id,stage).runningId,id);
      const owner=f.browser();
      assert.deepEqual(owner.progress,progress);
      assert.deepEqual(owner.jobs[0].progress,progress);
      assert.equal(owner.jobs[0].stage,stage);
      const presence={muse:'dispatching',gpt:'idle',gemini:'idle',codex:'idle',workbuddy:'idle'};
      for(let k=i;k<members.length;k++)presence[members[k]]=k===i?'running':'queued';
      assert.deepEqual(f.visitor(),{phase:'occupied',online:true,presence,progress});
      if(i+1<members.length)reject(()=>f.finish(id),409);
    }
    const result=box();
    assert.equal(f.finish(id,'done',result).confirmed,id);
    assert.equal(f.finish(id,'done',result).confirmed,id);
    reject(()=>f.finish(id),409);
    const done=f.read(id);
    assert.equal(done.result,result);missing(done,'stage');
    assert.deepEqual(done.progress,{members,stage:members.at(-1),completed:members.length});
    missing(f.visitor(),'progress');missing(f.browser(),'progress');
    assert.equal(f.poll().activeCount,0);
  }
  assert.equal(f.browser().jobs.length,12);
});

test('按实际成员就绪状态精确放行，正式 WorkBuddy 与共享余量分别生效',t=>{
  const f=setup(t);
  function check(fields,allow){
    f.poll(fields);
    assert.deepEqual(f.browser().smart,allow);
    for(const target of all){
      const packet=f.packet(target);
      if(allow.includes(target)){
        f.submit(packet);
        assert.equal(f.claim(fields.crew??full).claim.id,packet.id);
        f.finish(packet.id,'failed','');
      }else reject(()=>f.submit(packet),409);
    }
  }
  check({crew:'ready,ready,paused,paused,v38'},all);
  check({crew:legacy+',v38n'},['smartg','smartm','smartc','smartgm','smartgc']);
  check({crew:legacy+',v38sn'},['smartg','smartm','smartc','smartgm']);
  check({crew:'offline,offline,offline,offline,v38sn',ready:false},[]);
  check({crew:short},all.filter(t=>!['smartgc','smartgcb','smartgmcb'].includes(t)));
  assert.equal(f.browser().team,'paused');assert.equal(f.browser().teamplus,'paused');
  check({ready:false,workbuddy:'test'},['smartg','smartm','smartgm']);
  check({ready:false,workbuddy:'ready',crew:'offline,setup,ready,ready,v38'},['smartb']);
  check({ready:false,workbuddy:'paused',crew:'paused,ready,paused,paused,v38s'},['smartm']);
  check({crew:'setup,offline,ready,ready,v38',workbuddy:'offline'},['smartc']);
  check({ready:false,workbuddy:'test',crew:'offline,offline,offline,offline,v38s'},[]);
  f.poll();f.advance(20000);assert.deepEqual(f.browser().smart,[]);
  reject(()=>f.submit(f.packet('smartg')),409);
  f.poll();
  for(let i=0;i<5;i++)f.submit(f.packet('smartg'));
  assert.deepEqual(f.browser().smart,[]);
  const cancelled=f.browser('cancel',{id:f.browser().jobs[0].id});
  assert.deepEqual(cancelled.smart,all);missing(cancelled.jobs[0],'progress');
});

test('个人免费通道不可用时屏蔽含 WorkBuddy 的路线，旧授权单与不依赖 GPT 的 Gemini 仍可领取',t=>{
  const f=setup(t),j=f.packet('smartmb');
  const blocked='paused,ready,paused,paused,v38sn';
  const independent='paused,ready,paused,paused,v38s';
  f.submit(j);
  f.poll({crew:blocked,ready:false});
  const owner=f.browser();
  assert.equal(owner.ready,false);assert.equal(owner.workbuddy,'ready');assert.equal(owner.gemini,'ready');
  assert.deepEqual(owner.smart,['smartm']);assert.equal(f.claim(blocked).claim,undefined);
  reject(()=>f.claim(independent),409);
  for(const target of ['workbuddy','gemini','smartm']){
    const old=f.packet(target);
    f.submit(old);assert.equal(f.claim(blocked).claim.id,old.id);f.finish(old.id);
  }
  f.poll({crew:legacy+',v38n'});
  assert.equal(f.browser().team,'paused');assert.equal(f.browser().teamplus,'paused');
  for(const target of ['team','teamplus','smartb','smartmb','smartgmcb'])reject(()=>f.submit(f.packet(target)),409);
  f.poll({crew:independent,ready:false});
  assert.deepEqual(f.browser().smart,['smartm','smartb','smartmb']);
  assert.equal(f.claim(independent).claim.id,j.id);
  reject(()=>f.stage(j.id,'workbuddy',blocked),409);
  assert.equal(f.read(j.id).stage,'gemini');
  f.poll({crew:independent,ready:false,stage:j.id+'|workbuddy'});f.finish(j.id);
  f.poll({crew:'paused,paused,paused,paused,v38s',ready:false});
  assert.deepEqual(f.browser().smart,['smartb']);
});

test('五项心跳须完整，旧工作端、伪造后缀和状态变化均不能领取新任务',t=>{
  const f=setup(t,{crew:legacy}),job=f.packet('smartgc');
  missing(f.browser(),'smart');reject(()=>f.submit(job),409);
  for(const crew of [legacy+',',legacy+',V38',legacy+',v38,s',legacy+',v39',legacy+',v38s ',
    legacy+',v38ns',legacy+',v38nn',legacy+',v38N',legacy+',v38sn,',
    'ready,ready,ready,v38','ready,ready,ready,ready,v38,v38s','ready,ready,ready,test,v38']){
    reject(()=>f.poll({crew}),400);reject(()=>f.claim(crew),400);
  }
  for(const target of ['smart','smartmg','smartgg','smartbm','smartmc','smartgmc','smartgcB','smartgmcb ',[],null])
    reject(()=>f.submit(f.packet(target)),400);
  f.poll({crew:full});f.submit(job);
  assert.equal(f.worker('claim',{pairId:f.pairId}).claim,undefined);
  reject(()=>f.claim(legacy),409);reject(()=>f.claim(short),409);
  f.poll({crew:short});assert.equal(f.claim(short).claim,undefined);
  f.poll({crew:legacy});
  missing(f.browser(),'smart');assert.equal(f.claim().claim,undefined);
  reject(()=>f.claim(full),409);
  const old=f.packet('gpt');f.submit(old);assert.equal(f.claim().claim.id,old.id);f.finish(old.id);
  f.worker('poll',{ready:true});
  assert.equal(f.worker('claim',{pairId:f.pairId}).claim,undefined);
  f.poll({crew:full});assert.equal(f.claim(full).claim.id,job.id);
  reject(()=>f.stage(job.id,'codex',legacy),409);
  assert.equal(f.read(job.id).stage,'gpt');
  f.stage(job.id,'codex',short);f.finish(job.id);
});

test('拒绝冒用、越级、回退和无效交接，不按时间推进；失败只保留已核实的步数',t=>{
  const f=setup(t),j=f.packet('smartgmcb'),other=f.packet('smartg');
  f.submit(j);f.submit(other);f.claim();
  reject(()=>f.stage(other.id,'gpt'),409);reject(()=>f.stage(randomUUID(),'gemini'),409);
  reject(()=>f.stage(j.id,'codex'),409);reject(()=>f.stage(j.id,'workbuddy'),409);
  f.stage(j.id,'gemini');reject(()=>f.stage(j.id,'gpt'),409);
  reject(()=>f.stage(j.id,'workbuddy'),409);
  f.advance(14*60000);
  missing(f.visitor(),'progress');assert.deepEqual(f.browser().smart,[]);
  f.poll();
  const progress={members:routes.smartgmcb,stage:'gemini',completed:1};
  assert.deepEqual(f.visitor().progress,progress);assert.deepEqual(f.read(j.id).progress,progress);
  f.finish(j.id,'failed','');missing(f.visitor(),'progress');
  assert.deepEqual(f.read(j.id).progress,progress);
  reject(()=>f.stage(j.id,'codex'),409);
  f.claim();reject(()=>f.stage(other.id,'gemini'),400);
  f.worker('stop');assert.equal(f.read(other.id).status,'uncertain');missing(f.visitor(),'progress');
  assert.deepEqual(f.browser().smart,[]);
  f.poll({crew:legacy});missing(f.browser(),'smart');
});

test('旧团队的进度仅向 v38 心跳下的访客展示，直接派给单名员工的旧任务不附加进度',t=>{
  const f=setup(t,{crew:legacy}),j=f.packet('teamplus');
  f.submit(j);f.claim();missing(f.visitor(),'progress');missing(f.read(j.id),'progress');
  f.stage(j.id,'codex',full);
  const progress={members:routes.smartgmcb,stage:'codex',completed:2};
  assert.deepEqual(f.visitor().progress,progress);assert.deepEqual(f.read(j.id).progress,progress);
  f.poll();missing(f.visitor(),'progress');
  f.stage(j.id,'workbuddy',full);f.finish(j.id);missing(f.visitor(),'progress');
  const direct=f.packet('gpt');f.submit(direct);f.claim(full);
  missing(f.visitor(),'progress');missing(f.read(direct.id),'progress');
});

test('从 v3.7 表升级，重启后交接位置、旧配对和历史回执保留，超时与清理不破坏防重',t=>{
  const f=setup(t,{disk:true,crew:legacy}),old=f.packet('team'),result=box();
  f.submit(old);f.claim();f.stage(old.id,'workbuddy');f.finish(old.id,'done',result);
  f.browser('ack',{id:old.id});
  const inspect=fn=>{
    const db=new DatabaseSync(f.file);
    try{return fn(db)}finally{db.close()}
  };
  const count=table=>inspect(db=>db.prepare('SELECT count(*) AS n FROM '+table).get().n);
  inspect(db=>db.exec('DROP TABLE smart_targets'));
  f.reopen();
  assert.equal(f.read(old.id).result,result);
  assert.equal(f.poll({crew:full}).acknowledged[0].id,old.id);
  const j=f.packet('smartmcb');
  f.submit(j);f.claim(full);f.stage(j.id,'codex',full);f.reopen();
  assert.equal(f.claim(full).runningId,j.id);assert.equal(f.claim(full).claim,undefined);
  f.advance(25*60000-1);f.stage(j.id,'workbuddy',full);
  assert.equal(f.read(j.id).status,'running');
  f.advance(1);assert.equal(f.read(j.id).status,'uncertain');
  assert.equal(f.read(j.id).progress.completed,2);missing(f.visitor(),'progress');
  reject(()=>f.finish(j.id),409);
  assert.equal(count('smart_targets'),1);assert.equal(count('crew_targets'),1);
  f.advance(86400000-25*60000);f.poll({crew:full});
  assert.equal(count('smart_targets'),0);assert.equal(count('crew_targets'),0);
  reject(()=>f.submit(j),410);reject(()=>f.submit(old),410);
  f.submit(f.packet('smartm'));assert.equal(count('smart_targets'),1);
  f.worker('revoke');assert.equal(count('smart_targets'),0);assert.equal(count('used_ids'),0);
});
