// Local, isolated v4.0 workflow. No production URLs or live accounts.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes}from'node:crypto';
import {tmpdir}from'node:os';
import {join}from'node:path';
import {mkdirSync,mkdtempSync,readFileSync,rmSync}from'node:fs';
import {store,DAY}from'../worker/store.mjs';
import {makeKeys,connect,pickupKeys,openStats,openPickup,openDelivery,planFor}from'../relay/public/secure.mjs';
import {runner,identity}from'../worker/dispatch.mjs';
import {deliverySync}from'../worker/delivery.mjs';
import {staffSync}from'../worker/staff.mjs';
import {pickupSecret}from'../worker/pickup-key.mjs';
import {createStore}from'../relay/round.mjs';

async function scenario(measure,infer){
 const root=mkdtempSync(join(tmpdir(),'sj40-'));mkdirSync(join(root,'成果'));
 const db=await store(root),relay=createStore(':memory:');
 const crew='ready,paused,paused,paused,v38',pairId=randomUUID(),id=randomUUID(),client=await makeKeys(),workerKey=db.publicKey;
 const send=(op,data={})=>relay.worker(op,{workerKey,...(op==='poll'?{ready:true,workbuddy:'paused',crew}:{}),...data});
 let cookie;
 const visit=(op='state',body={})=>{const k=randomUUID(),r=relay.browser(op,body,cookie,k);if(r.renew)cookie=k;return r.state};
 const control=new AbortController();
 const stages=[];
 try{
  const m=await measure(db.salt,control.signal);
  const grant={pairId,clientKey:client.publicKey,identity:identity(m),until:Date.now()+DAY};
  send('poll');visit();visit('pair',{pairId,clientKey:client.publicKey});send('approve',{pairId,clientKey:client.publicKey});visit();db.set('grant',grant);
  const user=await connect(client.privateKey,workerKey,client.publicKey,pairId);
  const phone=await pickupKeys(pickupSecret(db.salt,pairId));
  const sync=deliverySync(db,root,send),logs=staffSync(db,root,send);
  await sync(grant,send('poll'));
  const text='请让 GPT 和 Codex 协作处理模拟库存。列出期末库存公式、结果和适用范围，答案限一百字，用阿拉伯数字。\n资料：期初 130 卷，入库 18 卷，出库 27 卷。';
  const target=planFor(text).target;assert.equal(target,'smartgc');
  const box=await user.seal('request',id,{text,target,at:Date.now(),parent:''});
  visit('submit',{pairId,id,box,target});const {claim}=send('claim',{pairId,crew});assert.equal(claim.id,id);
  const workflow=runner({db,root,measure,send,infer:async(task,start,signal)=>{
    const role=task.inputs.length===1?'gpt':'codex';
    if(role==='codex')assert.equal(task.inputs[1].name,'01GPT.md');
    const result=await infer(task,start,signal);
    await logs(grant,send('poll'));
    const scan=relay.pickup({token:phone.token,office:true});
    const live=(await openStats(phone,pairId,scan.stats)).logs[0];
    assert.equal(live.id,id);assert.equal(live.status,'running');assert.equal(live.steps.at(-1).employee,role);
    assert.ok(live.title.includes('模拟库存'));assert.equal(scan.office.progress.stage,role);assert.equal(scan.office.runningId,id);
    stages.push(role);return result;
  }});
  await workflow.execute(claim,grant,control.signal);
  const j=db.job(id);assert.equal(j.status,'done',j.reason);assert.equal(stages.join(),'gpt,codex');
  await sync(grant,send('poll'));await logs(grant,send('poll'));
  const response=relay.pickup({token:phone.token,office:true,id});
  assert.equal(response.office.runningId,null);
  const recent=await openStats(phone,pairId,response.stats);
  const p=await openPickup(phone,pairId,id,response.detail.packet,response.detail.ownerBox);
  const q=visit('packet',{id}).detail;
  const muse=await openDelivery(user,id,q.packet,q.wrapped,j.proof,p.text);
  assert.equal(p.reportSha256,muse.report.sha256);
  assert.equal(recent.logs.length,1);assert.equal(recent.logs[0].steps[1].file,'02Codex.md');
  assert.equal(recent.logs[0].status,'done');assert.equal(recent.logs[0].ackAt,null);
  assert.ok(!JSON.stringify(response).includes('模拟库存'));
  assert.equal(relay.browser('state',{},null,randomUUID()).state.jobs,undefined);
  assert.deepEqual(Buffer.from(muse.report.bytes),readFileSync(join(root,'成果',id,p.report.name)));
  assert.match(p.text,/121/);assert.match(new TextDecoder().decode(p.report.bytes),/01GPT.md → Codex/);
  assert.throws(()=>relay.pickup({token:randomBytes(32).toString('base64url'),office:true}));
  const fake=structuredClone(response.stats);fake.rows[0].id=randomUUID();
  await assert.rejects(openStats(phone,pairId,fake));
  return {when:new Date().toISOString(),route:stages,results:p.files.length,answerIncludes121:true,reportHash:p.reportSha256,
    protected:true,matching:true,steps:p.audit.steps,received:!!j.received};
 }finally{db.close();relay.close();rmSync(root,{recursive:true,force:true,maxRetries:4})}
}
test('v4.0 独立协作 • 动态日志、原稿交接、双端验收报告与落盘逐字节一致',async()=>{
 const m=async()=>({tag:'模拟',data:{at:new Date().toISOString(),login:'ChatGPT',plan:'plus',bucket:'codex',model:'gpt-6.3-astra',effort:'ultra',routeOK:true,modelOK:true,
   ordinaryUsageAllowed:true,stop:[],review:[],credits:{balance:0,hasCredits:false,unlimited:false},isolation:{systemProxy:'off'},windows:[{usedPercent:15,resetsAt:Date.now()/1000+7200}]}});
 const infer=async(_task,started)=>{started(1);return {ok:true,completed:true,code:0,answer:{proof:'SJ-TEST00000001',text:'130 + 18 - 27 = 121 卷。',files:[]}}};
 await scenario(m,infer);
});
