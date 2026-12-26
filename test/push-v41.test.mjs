// Isolated SQLite, synthetic P-256 keys and local HTTP only. No provider or
// guest device receives a message. The fixture acts as the registered phone.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,createDecipheriv,hkdfSync,randomUUID,randomBytes} from 'node:crypto';
import {mkdtempSync,readFileSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {request as httpRequest} from 'node:http';
import {setImmediate as turn} from 'node:timers/promises';
import {createRelay} from '../relay/server.mjs';
import {createStore} from '../relay/round.mjs';
import {phonePush} from '../relay/push.mjs';

const key=()=>createECDH('prime256v1').generateKeys('base64url');
const opaque=()=>randomBytes(48).toString('base64url');
const crew='ready,ready,ready,ready,v38';
function device(t) {
  const folder=mkdtempSync(join(tmpdir(),'sj-task-iphone-'));
  const lifecycle={};
  t.after(async()=>{await lifecycle.close?.();rmSync(folder,{recursive:true,force:true,maxRetries:4})});
  const dbPath=join(folder,'demo.sqlite');
  const pair=createECDH('prime256v1'),auth=randomBytes(16);
  const sub={token:opaque(),p256dh:pair.generateKeys('base64url'),auth:auth.toString('base64url')};
  const outbox=join(folder,'iphone','outbox.json');
  const out=()=>existsSync(outbox)?JSON.parse(readFileSync(outbox,'utf8')):null;
  let time=Date.now();
  function receive(status=201) {
    const envelope=out();
    assert.ok(envelope);
    assert.equal(envelope.endpoint,'https://web.push.apple.com/'+sub.token);
    const raw=Buffer.from(envelope.body,'base64url');
    const salt=raw.subarray(0,16),ephemeral=raw.subarray(21,86);
    const info=Buffer.concat([Buffer.from('WebPush: info\0'),pair.getPublicKey(),ephemeral]);
    const secret=hkdfSync('sha256',pair.computeSecret(ephemeral),auth,info,32);
    const key=hkdfSync('sha256',secret,salt,'Content-Encoding: aes128gcm\0',16);
    const nonce=hkdfSync('sha256',secret,salt,'Content-Encoding: nonce\0',12);
    const decipher=createDecipheriv('aes-128-gcm',key,nonce);
    decipher.setAuthTag(raw.subarray(-16));
    const message=Buffer.concat([decipher.update(raw.subarray(86,-16)),decipher.final()]);
    assert.equal(message.length,160);
    const payload=JSON.parse(message.subarray(0,message.lastIndexOf(2)).toString());
    if(payload.kind==='task')assert.equal(envelope.ttl,300);
    writeFileSync(join(folder,'iphone','receipt.json'),JSON.stringify({id:envelope.id,status,at:time}));
    return payload;
  }
  return {lifecycle,sub,dbPath,folder,receive,out,now:()=>time,jump:ms=>{time+=ms}};
}

test('4.1 手机通知 · 本人开关隔离、模拟手机解密真实领单/交接/退回/终态，重传和错误请求不发通知',async t=>{
  const f=device(t),secret=opaque(),workerKey=key(),clientKey=key(),pairId=randomUUID();
  const metrics=()=>({host:{diskPct:12,memAvailable:2**30},relay:{dataBytes:1024}});
  const server=createRelay({url:'http://127.0.0.1/',local:true,secret,dbPath:f.dbPath,metrics,now:f.now});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  f.lifecycle.close=async()=>{const closed=once(server,'close');server.close();await closed};
  const origin='http://127.0.0.1';
  const endpoint=origin+':'+server.address().port+'/api/';
  let muse,csrf,owner;
  async function call(path,body,headers={},expected=200){
    const req=httpRequest(endpoint+path,{method:body===undefined?'GET':'POST',agent:false,
      headers:{'content-type':'application/json',host:'127.0.0.1',...headers}});
    const response=once(req,'response');
    req.end(JSON.stringify(body));
    const [r]=await response;
    let content='';
    r.setEncoding('utf8');
    for await(const chunk of r)content+=chunk;
    const data=JSON.parse(content);
    assert.equal(r.statusCode,expected,path+' '+(data.error??''));
    const set=r.headers['set-cookie']?.[0]?.split(';')[0];
    if(set&&path==='resources/login')owner=set;
    else if(set)muse=set;
    if(data.csrf)csrf=data.csrf;
    await turn();
    return data;
  }
  const browser=(action,body)=>call(action,body,{origin,...(muse?{cookie:muse,'x-csrf':csrf}:{})});
  const worker=(action,body={},code)=>call('worker/'+action,{workerKey,...body},{authorization:'Bearer '+secret},code);
  const poll=(stage,expected)=>worker('poll',{ready:true,workbuddy:'ready',crew,...(stage?{stage}:{})},expected);
  const panel=(action,body,user=owner,code=200,extra={})=>call('resources/'+action,body,
    {'x-resource-panel':'1','x-task-notices':'1',origin,...(user?{cookie:user}:{}),...extra},code);
  const check=async()=>{const data=await panel('status');return data.push};
  await poll();await browser('state');await browser('pair',{pairId,clientKey});
  await worker('approve',{pairId,clientKey});
  assert.equal((await browser('state')).phase,'paired');
  const {code}=await worker('resource-code',{bytes:'0',files:'0',backupBytes:'0',backupFiles:'0'});
  await panel('login',{code});
  const prefs={enabled:true,handoffs:true};
  await panel('push-tasks',prefs,muse,403);
  await panel('push-tasks',prefs,null,403);
  await panel('push-tasks',prefs,owner,403,{origin:'https://other.example.test'});
  await panel('push-tasks',prefs,owner,409);
  await panel('push-tasks',{...prefs,content:'not allowed'},owner,400);
  await panel('push-tasks',{...prefs,enabled:'false'},owner,400);
  const subscribed=await panel('subscribe',f.sub);
  assert.deepEqual(subscribed.push.task,{...prefs,last:null});
  assert.ok(!JSON.stringify(subscribed).includes(f.sub.token));
  const {ack}=f.receive();
  assert.equal((await check()).last.state,'accepted');
  const id=randomUUID(),request={id,box:opaque(),target:'smartgmcb',pairId};
  await browser('submit',request);await browser('submit',request);
  assert.equal(f.out(),null);
  await worker('claim',{pairId,crew});
  const envelope=f.out();
  await panel('push-receipt',{ack},null);
  assert.equal((await check()).last.state,'delivered'); // late test ACK cannot discard a task
  assert.deepEqual(f.out(),envelope);
  assert.equal((await worker('claim',{pairId,crew})).claim,undefined);
  assert.deepEqual(f.receive(),{kind:'task',event:'start',employee:'gpt'});
  assert.equal((await check()).task.last.state,'accepted');
  await poll(id+'|gpt');await poll(id+'|workbuddy',409);
  assert.equal(f.out(),null);
  let previous='gpt';
  for(const next of ['gemini','gpt|return','gemini','codex','workbuddy']){
    const stage=id+'|'+next;
    await poll(stage);const expected=f.out().id;
    await poll(stage);assert.equal(f.out().id,expected);
    const employee=next.split('|')[0];
    assert.deepEqual(f.receive(),{kind:'task',event:employee==='gpt'?'return':'handoff',from:previous,employee});
    await check();assert.equal(f.out(),null);previous=employee;
  }
  const final={id,pairId,status:'done',result:opaque()};
  await worker('finish',final);
  assert.deepEqual(f.receive(),{kind:'task',event:'done',employee:'workbuddy'});
  const state=await check();
  assert.equal(state.task.last.state,'accepted');assert.equal(state.last.kind,'test');
  assert.ok(!JSON.stringify(state).includes(id));
  await worker('finish',final);
  assert.equal(f.out(),null);
  await panel('push-tasks',{enabled:true,handoffs:false});
  const second=randomUUID();
  await browser('submit',{...request,id:second,box:opaque()});
  await worker('claim',{pairId,crew});f.receive();await check();
  await poll(second+'|gemini');assert.equal(f.out(),null);
  await poll(second+'|gpt|return');
  assert.deepEqual(f.receive(),{kind:'task',event:'return',employee:'gpt',from:'gemini'});
  await check();
  await worker('finish',{pairId,id:second,status:'failed',result:''});
  assert.deepEqual(f.receive(),{kind:'task',event:'failed',employee:'gpt'});
  await check();
  await panel('push-tasks',{enabled:false,handoffs:true});
  const third=randomUUID();
  await browser('submit',{id:third,pairId,box:opaque()});await worker('claim',{pairId,crew});
  await worker('finish',{id:third,pairId,status:'done',result:opaque()});
  assert.equal(f.out(),null);assert.equal((await check()).enabled,true);
  await worker('revoke');await panel('push-tasks',prefs,owner,403);
});

test('4.1 手机通知 · 超时、停止和中转重启只记一次，通知故障不阻塞订单',t=>{
  const f=device(t),workerKey=key(),clientKey=key(),pairId=randomUUID(),events=[];
  const open=()=>createStore(f.dbPath,f.now,(owner,data,until)=>{
    assert.equal(owner,pairId);assert.ok(until>f.now());events.push(data);throw Error('模拟推送写入故障')
  });
  let db=open(),muse;
  f.lifecycle.close=()=>db.close();
  const send=(action,body={})=>db.worker(action,{workerKey,...body});
  const poll=()=>send('poll',{ready:true,workbuddy:'ready',crew});
  const browser=(action='state',body={})=>{
    const replacement=opaque(),r=db.browser(action,body,muse,replacement);
    if(r.renew)muse=replacement;
    return r.state;
  };
  poll();browser();browser('pair',{pairId,clientKey});send('approve',{pairId,clientKey});browser();
  const first=randomUUID();
  browser('submit',{id:first,pairId,box:opaque()});
  assert.equal(send('claim',{pairId,crew}).claim.id,first);
  f.jump(12*60_000);db.sweep();db.sweep();
  assert.equal(browser().jobs[0].status,'uncertain');
  db.close();db=open();poll();db.sweep();
  const next=randomUUID();
  browser('submit',{id:next,pairId,box:opaque(),target:'workbuddy'});
  assert.equal(send('claim',{pairId,crew}).claim.id,next);
  send('stop');send('stop');
  assert.deepEqual(events,[{event:'start',employee:'codex'},{event:'uncertain',employee:'codex'},
    {event:'start',employee:'workbuddy'},{event:'uncertain',employee:'workbuddy'}]);
});

function phone(t){
  const d=device(t),owner=randomUUID(),start=()=>phonePush({dbPath:d.dbPath,now:d.now});
  let p=start();
  const status=()=>p.status(owner,true);
  p.change(owner,'subscribe',d.sub);d.receive();status();
  return {...d,status,owner,run:info=>p.prepare(owner,info,d.now()+1000_000)?.(),
    configure:(enabled,handoffs)=>p.change(owner,'push-tasks',{enabled,handoffs}),
    drain:()=>p.drain(owner),observe:(...cats)=>p.observe(owner,cats),restart:()=>{p=start()},
    revoke:()=>p.binding(null),get client(){return p}};
}
test('4.1 手机通知 · 旧订阅默认启用，容量恢复优先，排队有界并在过期或解绑后清空',t=>{
  const f=phone(t),handoff={event:'handoff',from:'gemini',employee:'codex'};
  assert.deepEqual(f.status().task,{enabled:true,handoffs:true,last:null});
  f.run({event:'start',employee:'codex',text:'HIDDEN',id:'fixture'});
  f.observe('disk');
  f.run(handoff);
  assert.deepEqual(f.receive(),{kind:'task',event:'start',employee:'codex'});
  f.drain();assert.deepEqual(f.receive(),{kind:'alert',categories:['disk']});
  f.observe();
  assert.deepEqual(f.receive(),{kind:'recovery',categories:['disk']});
  f.drain();
  const current=f.out().id;
  f.restart();f.drain();assert.equal(f.out().id,current);
  assert.deepEqual(f.receive(503),{kind:'task',...handoff});
  f.drain();assert.equal(f.status().task.last.state,'failed');
  f.jump(5*60_000);f.observe();assert.equal(f.out(),null);
  f.run({event:'untrusted',employee:'codex'});f.run({event:'done',employee:'not valid'});
  assert.equal(f.out(),null);
  f.run(handoff);
  for(let i=0;i<15;i++)f.run(handoff);
  f.run({event:'done',employee:'workbuddy'});
  const state=JSON.parse(readFileSync(join(f.folder,'iphone-state.json'),'utf8'));
  assert.equal(state.tasks.length,8);assert.equal(state.tasks.at(-1).event,'done');
  assert.ok(!JSON.stringify(state).includes('HIDDEN'));
  f.configure(true,false);f.drain();
  assert.equal(f.receive().event,'done');
  f.drain();f.configure(true,true);
  f.run(handoff);f.run({event:'failed',employee:'codex'});
  f.jump(2*60_000);f.drain();
  assert.equal(f.out(),null);assert.equal(f.client.queued(),false);
  f.run(handoff);f.run(handoff);f.configure(false,true);
  assert.equal(f.out(),null);f.restart();f.run(handoff);assert.equal(f.out(),null);
  f.observe('memory');assert.equal(f.receive().kind,'alert');f.status();
  f.configure(true,true);f.run(handoff);f.run(handoff);f.revoke();f.restart();f.drain();
  assert.equal(f.out(),null);assert.equal(f.status().enabled,false);
});
test('4.1 手机通知 · APNs 订阅失效、授权到期和绑定变化不得向旧设备继续发送',t=>{
  const f=phone(t),notice={event:'done',employee:'workbuddy'};
  const send=f.client.prepare(f.owner,notice,f.now()+1);
  f.jump(2);send();assert.equal(f.out(),null);
  f.run(notice);f.run(notice);f.receive(410);f.drain();
  assert.equal(f.status().task.last.state,'expired');assert.equal(f.status().enabled,false);
  assert.equal(f.out(),null);
  f.client.change(f.owner,'subscribe',f.sub);f.receive();f.drain();
  const old=f.client.prepare(f.owner,notice,f.now()+5000);
  f.revoke();old();f.drain();assert.equal(f.out(),null);
});

