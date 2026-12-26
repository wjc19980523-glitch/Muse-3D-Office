// 只在隔离进程内运行，替换控制台、网络、身份读取和子进程边界，复用正式入口和两端状态机。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {conf,model} from '../worker/process.mjs';
import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {createStore} from '../relay/round.mjs';
import {connect,makeKeys,openDelivery} from '../relay/public/secure.mjs';
import {store} from '../worker/store.mjs';

test('工作台入口　前台核对与撤销，托盘沿用配对、暂停、追问、断管停机',async t=>{
 const root=mkdtempSync(join(tmpdir(),'模拟工作台-'));
 for(const d of ['empty','资料','成果'])mkdirSync(join(root,d));
 const relay=createStore(':memory:');
 const tty=new EventEmitter();
 tty.close=()=>tty.removeAllListeners();
 let cookie=null, code='', shared, pass=0, sent=0, reads=0, starts=0, bad=false, problem, loops=0, firstId, secondId;
 const pairId=randomUUID(),pair=await makeKeys();
 function browser(action='state',data={}){
   const next=randomUUID(), r=relay.browser(action,data,cookie,next);
   if(r.renew)cookie=next;
   return r.state;
 }
 const commands=[],remote=[],polls=[];
 const previous=Object.getOwnPropertyDescriptor(globalThis,'mockDesk');
 let idle,disconnect=false,losePair=false,launches=0;
 const stub=globalThis.mockDesk={
   root,tty,conf,model,
   log(...args){const s=args.join(' '); if(s.includes('核对码不匹配'))bad=true;commands.push(s)},
   preflight(){
     reads++;
     return {tag:'fixture-id',data:{login:'ChatGPT',plan:'plus',bucket:'test',model:'test',routeOK:true,modelOK:true,
       at:new Date().toISOString(),windows:[{usedPercent:4,resetsAt:Math.floor(Date.now()/1000)+3600}],
       ordinaryUsageAllowed:true,credits:{balance:0,hasCredits:false},stop:[],review:[]}};
   },
   run(argv,{input,onLine,onSpawn}){
     const req=JSON.parse(input.trim().split('\n').at(-1));
     const proof=input.match(/SJ-[0-9A-Z]{12}/)[0];
     assert.equal(req.text,'模拟请求'+pass);
     assert.equal(req.history.length,pass-1);
     if(pass===2)assert.equal(req.history[0].answer,'模拟答复1');
     starts++;onSpawn(300+starts);
     onLine({type:'thread.started',thread_id:randomUUID()});
     onLine({type:'turn.started'});
     onLine({type:'item.completed',item:{type:'agent_message',id:'item_1',text:JSON.stringify({text:'模拟答复'+pass,proof,files:[]})}});
     onLine({type:'turn.completed',usage:{input_tokens:7}});
     return {code:0};
   },
   channel:workerKey=>async (act,data={})=>{
     remote.push(act);
     if(act==='poll')polls.push(data.ready);
     if(disconnect&&act==='poll'){disconnect=false;throw Error('模拟中转断网')}
     if(losePair&&act==='poll'){losePair=false;return {paired:false,pending:[]}}
     return relay.worker(act,{...data,workerKey});
   },
   async delay(){
     await new Promise(r=>setTimeout(r,10));
     try{
       assert.ok(++loops<80,'模拟循环超出上限');
       if(idle)return await idle(loops);
       const state=browser();
       if(state.phase==='new'){
         assert.equal(pass,1);
         shared=await connect(pair.privateKey,state.workerKey,pair.publicKey,pairId);
         code=shared.code;
         browser('pair',{pairId,clientKey:pair.publicKey});
         tty.emit('line',code==='00000000'?'00000001':'00000000');
       }else if(state.phase==='pending'){
         if(bad)tty.emit('line',code);
       }else if(state.phase==='paired'&&state.ready){
         assert.ok(bad);
         if(sent<pass){
           const id=randomUUID(),parent=pass===1?'':pass===2?firstId:secondId;
           if(pass===1)firstId=id;else if(pass===2)secondId=id;
           const box=await shared.seal('request',id,{text:'模拟请求'+pass,parent,at:Date.now()});
           browser('submit',{pairId,id,box});sent++;
         }else if(state.jobs[0]?.status==='done'){
           const id=state.jobs[0].id;
           const d=browser('read',{id}).detail;
           const result=await shared.open('result',id,d.result);
           assert.equal(result.text,'模拟答复'+pass);
           assert.throws(()=>browser('ack',{id}),/核验单/);
           if(!state.jobs[0].hasPacket)return;
           const packet=browser('packet',{id}).detail;
           const {receipt}=await openDelivery(shared,id,packet.packet,packet.wrapped,result.proof,result.text);
           assert.match(new TextDecoder().decode(receipt.bytes),new RegExp(id));
           assert.throws(()=>browser('ack',{id,receipt:'f'.repeat(64)}),/核验单/);
           assert.ok(browser('ack',{id,receipt:receipt.sha256}).jobs[0].ackAt);
           if(pass===1)tty.emit('line','Q');
           else tty.emit('close'); // 托盘父进程退出，输入管道被关闭。
         }else assert.ok(['queued','running'].includes(state.jobs[0]?.status));
       }
     }catch(e){problem=e;tty.emit('line','Q');stub.proc.emit('SIGTERM')}
   }
 };
 const doubles={
   'process.mjs':'export const home=mockDesk.root,run=mockDesk.run,conf=mockDesk.conf,model=mockDesk.model;',
   'channel.mjs':'export const channel=mockDesk.channel,url="https://example.invalid/";',
   'meter.mjs':'export const preflight=mockDesk.preflight,stamp=()=>new Date().toISOString();',
   'node:readline':'export const createInterface=()=>mockDesk.tty;',
   'node:timers/promises':'export const setTimeout=mockDesk.delay;'
 };
 const hook=registerHooks({
   resolve(spec,ctx,next){
     const key=spec.replace(/^\.\//,'');
     if(Object.hasOwn(doubles,key)&&ctx.parentURL?.includes('/worker/'))return {url:'data:text/javascript,'+encodeURIComponent(doubles[key]),shortCircuit:true};
     return next(spec,ctx);
   },
   load(url,ctx,next){
     if(url.includes('/worker/main.mjs?sim=')){
       // 不改动正式入口的启动条件，分别模拟终端、管道和本机启动标记。
       const text='const process=mockDesk.proc,console=mockDesk.console;\n'+readFileSync(new URL(url),'utf8');
       return {format:'module',source:text,shortCircuit:true};
     }
     return next(url,ctx);
   }
 });
 const unexpected=()=>assert.fail('当前启动方式不应进入接单循环');
 async function launch(action,{flag='1',inputTTY=action==='start',outputTTY=action==='start',tick,offline=false}={}){
   const proc=stub.proc=new EventEmitter();
   proc.stdin=Object.assign(new EventEmitter(),{isTTY:inputTTY||undefined});
   proc.stdout=Object.assign(new EventEmitter(),{isTTY:outputTTY||undefined,write:value=>{stub.log(String(value));return true}});
   proc.env=flag?{SHUJIAN_TRAY:flag}:{};
   proc.argv=['node','main.mjs',action];
   stub.console={log:stub.log,error:stub.log};
   idle=tick;loops=0;problem=null;disconnect=offline;losePair=false;
   const start=commands.length,offset=remote.length,measure=reads,first=polls.length;
   await import('../worker/main.mjs?sim='+ ++launches);
   if(problem)throw problem;
   const lines=commands.slice(start).flatMap(s=>s.split(/\r?\n/));
   const states=lines.filter(s=>s.startsWith('SJ_TRAY:')).map(s=>s.slice(8));
   const calls=remote.slice(offset);
   if(action==='tray'){
     assert.ok(!calls.includes('approve')&&!calls.includes('revoke'),'托盘不得配对或撤销');
     if(calls.length)assert.equal(polls[first],false,'托盘启动时必须先以不可接单状态核对配对');
     for(const state of states)assert.match(state,/^(online|paused|busy|offline|unpaired|stopped|checking|limit|duplicate|error)$/);
     assert.ok(!lines.some(s=>s.includes('模拟请求')||s.includes('模拟答复')||(code&&s.includes(code))));
   }else assert.deepEqual(states,[]);
   return {states,calls,reads:reads-measure,exit:proc.exitCode??0,ready:polls.slice(first)};
 }
 try{
   await t.test('托盘须由指定启动标记及双向管道启动，普通入口仍须交互终端',async()=>{
     for(const options of [{flag:''},{flag:'true'},{inputTTY:true},{outputTTY:true},{inputTTY:true,outputTTY:true}]){
       const result=await launch('tray',{...options,tick:unexpected});
       assert.notEqual(result.exit,0);
       assert.deepEqual(result.states,['error']);
       assert.deepEqual(result.calls,[]);
       assert.equal(result.reads,0);
     }
     const result=await launch('start',{inputTTY:false,outputTTY:false,tick:unexpected});
     assert.notEqual(result.exit,0);assert.deepEqual(result.calls,[]);
   });
   await t.test('无配对时托盘直接退出，不能等待核对码或撤销授权',async()=>{
     const r=await launch('tray',{tick:unexpected});
     assert.ok(r.states.includes('unpaired'));
     assert.deepEqual(r.calls,[]);
     assert.equal(r.reads,0);
     assert.equal(starts,0);
   });
   await t.test('前台拒绝错误核对码，正确授权一次，完成首单后按 Q 保留配对',async()=>{
     pass=1;
     const r=await launch('start',{flag:''});
     assert.equal(r.exit,0);assert.equal(r.reads,2);
     assert.equal(starts,1);assert.equal(browser().phase,'paired');assert.equal(browser().online,false);
     assert.equal(r.calls.filter(x=>x==='approve').length,1);
   });
   await t.test('托盘遇到已经运行的本机实例时退出，不接管配对',async()=>{
     const db=await store(root);
     try{
       const r=await launch('tray',{tick:unexpected});
       assert.deepEqual(r.states,['duplicate']);assert.notEqual(r.exit,0);
       assert.equal(r.reads,0);assert.deepEqual(r.calls,[]);
     }finally{db.close()}
   });
   await t.test('开机断网等待时即已监听输入，父进程关闭后不重试也不接单',async()=>{
     const r=await launch('tray',{offline:true,tick:()=>tty.emit('close')});
     assert.deepEqual(r.states,['offline','stopped']);
     assert.deepEqual(r.calls,['poll']);assert.equal(r.reads,0);
     assert.equal(browser().online,false);assert.equal(browser().phase,'paired');
   });
   await t.test('开机暂时断网不读取账号，握手后才检查，父进程输出管道失败时停止',async()=>{
     const before=reads;
     const r=await launch('tray',{offline:true,tick:n=>{
       if(n===1){
         assert.equal(reads,before);assert.equal(browser().online,false);
         tty.emit('line','R');tty.emit('line',code);
       }else{
         assert.equal(n,2);assert.equal(browser().ready,true);
         stub.proc.stdout.emit('error',Error('模拟输出管道关闭'));
       }
     }});
     assert.deepEqual(r.ready,[false,false,true]);
     assert.deepEqual(r.states,['offline','checking','online','stopped']);
     assert.equal(r.calls.at(-1),'stop');assert.equal(r.reads,1);
     assert.equal(browser().phase,'paired');assert.equal(browser().online,false);
   });
   await t.test('托盘忽略 R 和数字，P 暂停与恢复，断网后重新上线，Q 保留配对',async()=>{
     const r=await launch('tray',{tick:n=>{
       const s=browser();
       assert.equal(s.phase,'paired');
       if(n===1){assert.equal(s.ready,true);tty.emit('line',code);tty.emit('line','R')}
       else if(n===2){assert.equal(s.ready,true);tty.emit('line','P')}
       else if(n===3){assert.equal(s.ready,false);tty.emit('line','P')}
       else if(n===4){assert.equal(s.ready,true);disconnect=true}
       else if(n===6){assert.equal(s.ready,true);tty.emit('line','Q')}
     }});
     assert.equal(loops,6);
     assert.equal(r.exit,0);assert.equal(r.reads,2);
     assert.match(r.states.join(' '),/online .*paused .*online .*offline .*online .*stopped/);
     assert.equal(r.calls.at(-1),'stop');
     assert.equal(browser().phase,'paired');assert.equal(browser().online,false);assert.equal(starts,1);
   });
   await t.test('托盘重启沿用原浏览器与追问上下文，忙碌后输入管道关闭即停止',async()=>{
     pass=2;
     const r=await launch('tray');
     assert.equal(r.exit,0);assert.equal(r.reads,2);assert.equal(starts,2);
     assert.match(r.states.join(' '),/online .*busy .*stopped/);
     assert.equal(r.calls.at(-1),'stop');
     assert.equal(browser().online,false);assert.equal(browser().phase,'paired');
   });
   await t.test('本机没有有效授权时，托盘不得将中转上的既有配对撤销',async()=>{
     async function grant(value){
       const db=await store(root);
       try{const old=db.get('grant');db.set('grant',value);return old}finally{db.close()}
     }
     const saved=await grant(null);
     try{
       const r=await launch('tray',{tick:unexpected});
       assert.ok(r.states.includes('unpaired'));assert.deepEqual(r.calls,[]);
       await grant({...saved,until:Date.now()-1});
       const expired=await launch('tray',{tick:unexpected});
       assert.deepEqual(expired.states,['unpaired']);assert.deepEqual(expired.calls,[]);assert.equal(expired.reads,0);
       await grant({...saved,pairId:randomUUID()});
       const different=await launch('tray',{tick:unexpected});
       assert.deepEqual(different.states,['unpaired']);assert.deepEqual(different.calls,['poll']);assert.equal(different.reads,0);
       assert.equal(browser().phase,'paired');
     }finally{await grant(saved)}
   });
   await t.test('托盘运行中配对失效后退出，不发送撤销或继续等待配对',async()=>{
     const r=await launch('tray',{tick:n=>{assert.equal(n,1);losePair=true}});
     assert.deepEqual(r.states,['checking','online','unpaired']);
     assert.equal(r.calls.at(-1),'poll');
     assert.equal(r.reads,1);assert.equal(starts,2);
   });
   await t.test('超过旧的共享次数上限后重启托盘仍能领取新单，保留原记录',async()=>{
     const db=await store(root);
     try{
       const now=Date.now();
       for(let count=db.count(now);count<24;count++){
         assert.equal(db.reserve(db.begin(randomUUID(),pairId,now),now),true);
       }
     }finally{db.close()}
     pass=3;
     const r=await launch('tray');
     assert.match(r.states.join(' '),/checking online .*busy .*stopped/);
     assert.deepEqual(r.ready.slice(0,2),[false,true]);
     assert.ok(r.calls.includes('claim'));assert.equal(starts,3);
     const reopened=await store(root);
     try{assert.equal(reopened.count(Date.now()),25)}finally{reopened.close()}
   });
   await t.test('重新打开交互终端后可按 R 撤销，旧浏览器不能读取原单',async()=>{
     const r=await launch('start',{flag:'',tick:()=>tty.emit('line','R')});
     assert.equal(r.exit,0);assert.equal(r.calls.at(-1),'revoke');
     assert.equal(browser().online,false);assert.equal(browser().phase,'new');
     assert.equal(starts,3);
   });
   assert.throws(()=>browser('read',{id:firstId}));
   const log=readFileSync(join(root,'工作台记录.txt'),'utf8');
   assert.ok(log.includes(firstId)&&log.includes(secondId)&&!log.includes('模拟请求'));
   assert.ok(!log.includes(code));
   assert.ok(log.split('\n').some(line=>line.includes(firstId)&&line.includes('已读  20')),'停机期间的已读时间应在重开后自动同步');
   assert.equal(commands.filter(x=>x.includes('授权完成')).length,1);
 }finally{
   hook.deregister();
   if(previous)Object.defineProperty(globalThis,'mockDesk',previous);else delete globalThis.mockDesk;
   relay.close();rmSync(root,{recursive:true,force:true,maxRetries:3});
 }
});
