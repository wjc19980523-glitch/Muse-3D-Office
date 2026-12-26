// 测试专用的内存中转与临时工作台。
import {randomUUID,randomBytes} from 'node:crypto';
import {resolve} from 'node:path';
import {createStore} from '../relay/round.mjs';
import {makeKeys,connect} from '../relay/public/secure.mjs';
import {store,DAY} from '../worker/store.mjs';
import {runner,identity,isUsable} from '../worker/dispatch.mjs';
import {home as realHome} from '../worker/process.mjs';
import {openAIModel,reasoning} from '../worker/reasoning.mjs';
import assert from 'node:assert/strict';

export function mockUsage(now){
 return {tag:'synthetic',data:{login:'ChatGPT',plan:'simulated',at:new Date(now).toISOString(),model:openAIModel,effort:reasoning,
  ordinaryUsageAllowed:true,routeOK:true,modelOK:true,credits:{balance:0,hasCredits:false,unlimited:false},
  review:[],stop:[],windows:[{minutes:300,resetsAt:Math.ceil(now/1000)+10000,usedPercent:7}]}};
}
export async function lab(home,{measure,engine,activity=()=>{},now=Date.now,verifiedReports=false}={}){
 assert.notEqual(resolve(home).toLowerCase(),resolve(realHome).toLowerCase());
 assert.ok(engine?.bridge||measure);
 if(!measure)measure=async()=>mockUsage(now());
 const db=await store(home);
 let relay;
 try{
   const sample=await measure();
   assert.ok(isUsable(sample),'会员预检不通过');
   relay=createStore(':memory:',now);
   const crew='ready,ready,ready,ready,v38',pairId=randomUUID(),browserKeys=await makeKeys();
   const clientKey=browserKeys.publicKey,workerKey=db.publicKey;
   const worker=(op,data={})=>relay.worker(op,{workerKey,...(op==='poll'?{crew,workbuddy:'ready',projects:verifiedReports?'v43':'v42'}:{}),...data});
   let cookie;
   const browser=(op='state',data={})=>{
     const next=randomBytes(42).toString('base64url');
     const resp=relay.browser(op,data,cookie,next);if(resp.renew)cookie=next;
     return resp.state;
   };
   const visitor=()=>relay.browser('state',{},undefined,randomBytes(42).toString('base64url')).state;
   worker('poll',{ready:true});browser();browser('pair',{pairId,clientKey});worker('approve',{pairId,clientKey});
   assert.equal(browser().phase,'paired');
   const channel=await connect(browserKeys.privateKey,workerKey,clientKey,pairId);
   const grant={pairId,clientKey,identity:identity(sample),until:now()+30*DAY};
   db.set('grant',grant);
   const send=async(op,data)=>worker(op,data);
   const setup=(over={})=>runner({db,root:home,send,measure,development:true,projectEngine:engine,now,activity,verifiedReports,
    infer:async()=>{throw Error('不能转到普通任务')},...over});
   const flow=setup();
   async function submit(text,parent=''){
     const id=randomUUID(),at=now(),box=await channel.seal('request',id,{text,parent,at});
     worker('poll',{ready:true});
     browser('submit',{pairId,id,box});browser('submit',{pairId,id,box});
     assert.equal(browser().jobs.filter(j=>j.id===id).length,1);
     const claim=worker('claim',{pairId,crew}).claim;
     assert.equal(claim.id,id);
     return claim;
   }
   async function result(id){
     const detail=browser('read',{id}).detail;
     return {detail,answer:detail.result?await channel.open('result',id,detail.result):null,job:db.job(id)};
   }
   const run=async(text,parent='')=>{
     const c=await submit(text,parent);
     await flow.execute(c,grant,new AbortController().signal);
     return result(c.id);
   };
   return {flow,db,channel,grant,worker,browser,visitor,result,setup,submit,run,close(){db.close();relay.close()}};
 }catch(error){db.close();relay?.close();throw error}
}
