import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes, createPublicKey, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { phonePush } from '../relay/push.mjs';
import { runInNewContext } from 'node:vm';
const sub=()=>({token:randomBytes(72).toString('base64url'),p256dh:createECDH('prime256v1').generateKeys('base64url'),auth:randomBytes(16).toString('base64url')});
const owner='local-test-owner',hour=3600*1000;
function env(t) {
  const folder=mkdtempSync(join(tmpdir(),'sj-notify-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  let time=Date.now();
  const start=()=>phonePush({dbPath:join(folder,'demo.sqlite'),now:()=>time});
  let client=start();
  const path=join(folder,'iphone','outbox.json');
  const out=()=>existsSync(path)?JSON.parse(readFileSync(path,'utf8')):null;
  const status=()=>client.status(owner);
  function receipt(code){
    writeFileSync(join(folder,'iphone','receipt.json'),JSON.stringify({id:out().id,status:code,at:time}));
    return status().last.state;
  }
  return {out,status,receipt,jump:ms=>{time+=ms},restart:()=>{client=start()},observe:(...keys)=>client.observe(owner,keys),
    change:(op='subscribe',data=sub())=>client.change(owner,op,data),revoke:()=>client.binding(null)};
}
test('iPhone · 只允许当前单个订阅，始终隐藏订阅信息，首次绑定恰好排队一条测试',t=>{
  const f=env(t),data=sub();
  f.change('subscribe',data);
  const mail=f.out(),s=f.status();
  assert.equal(s.last.state,'queued');
  assert.equal(mail.endpoint,'https://web.push.apple.com/'+data.token);
  for(const v of Object.values(data))assert.ok(!JSON.stringify(s).includes(v));
  assert.equal(mail.ttl,300);
  assert.equal(Buffer.from(mail.body,'base64url').readUInt32BE(16),4096);
  assert.match(mail.authorization,/^vapid t=[\w.-]+, k=[\w-]{87}$/);
  const [head,payload,sig]=mail.authorization.split(',')[0].slice(8).split('.');
  const claims=JSON.parse(Buffer.from(payload,'base64url'));
  assert.equal(claims.aud,'https://web.push.apple.com');
  const b=Buffer.from(s.publicKey,'base64url');
  const key=createPublicKey({key:{kty:'EC',crv:'P-256',x:b.subarray(1,33).toString('base64url'),y:b.subarray(33).toString('base64url')},format:'jwk'});
  assert.ok(verify('sha256',Buffer.from(head+'.'+payload),{key,dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url')));
  f.change('subscribe',data);
  assert.deepEqual(f.out(),mail);
  assert.throws(()=>f.change(),e=>e.status===409);
  assert.equal(f.receipt(201),'accepted');
  assert.throws(()=>f.change('push-test',{}),e=>e.status===429);
  f.jump(60000);
  f.change('push-test',{});
  assert.notEqual(f.out().id,mail.id);
  f.change('unsubscribe',{});
  assert.equal(f.out(),null);
  assert.equal(f.status().enabled,false);
});
test('iPhone · 按类别合并，重启与重复采样不刷屏，六小时再提醒，全恢复发一次',t=>{
  const f=env(t);f.change();f.receipt(201);
  f.observe('memory','disk');
  assert.equal(f.status().last.kind,'alert');f.receipt(201);
  f.restart();f.jump(6*hour-1);f.observe('memory','disk');
  assert.equal(f.out(),null);
  f.jump(1);f.observe('disk','memory');
  assert.ok(f.out());f.receipt(201);
  f.observe('memory');assert.equal(f.out(),null);
  f.observe('memory','storage');assert.equal(f.status().last.kind,'alert');f.receipt(201);
  f.observe();assert.equal(f.status().last.kind,'recovery');f.receipt(201);
  f.observe();assert.equal(f.out(),null);
  f.observe('memory');assert.ok(f.out());
  f.revoke();f.restart();assert.equal(f.out(),null);
  assert.equal(f.status().enabled,false);
});
test('iPhone · 无效订阅解绑，测试网络超时不重发，资源预警可有限重试',t=>{
  const f=env(t);f.change();f.jump(120000);
  f.observe();assert.equal(f.status().last.state,'failed');assert.equal(f.out(),null);
  f.observe('disk');
  const one=f.out();assert.equal(f.receipt(503),'failed');
  f.jump(60000);f.observe('disk');assert.notEqual(one.id,f.out().id);
  f.receipt(429);f.jump(120000);f.observe('disk');f.receipt(0);
  f.jump(180000);f.observe('disk');assert.equal(f.out(),null);
  f.observe();assert.equal(f.receipt(410),'expired');assert.equal(f.status().enabled,false);
});
test('iPhone · 不接受任意地址、无效公钥或额外消息内容',t=>{
  const f=env(t);
  for (const invalid of [{token:'https://example.invalid/public'},{token:'short'},{p256dh:'fake'},{auth:''},{message:'private data'}])
    assert.throws(()=>f.change('subscribe',{...sub(),...invalid}),e=>e.status===400);
  assert.equal(f.out(),null);
});
test('iPhone · 锁屏只呈现固定分类，显示成功才发单次匿名回执，点击只到本人入口',async()=>{
  const actions={},notifications=[],receipts=[],windows=[];
  const self={registration:{showNotification:async(title,o)=>notifications.push([title,o])},clients:{openWindow:async url=>windows.push(url)},addEventListener:(n,f)=>actions[n]=f};
  runInNewContext(readFileSync('relay/public/iphone-sw.js','utf8'),{self,fetch:async(...args)=>receipts.push(args)});
  assert.deepEqual(Object.keys(actions).sort(),['install','notificationclick','push']);
  let installed=0;self.skipWaiting=async()=>{installed++};
  let update;actions.install({waitUntil:p=>update=p});await update;assert.equal(installed,1);
  function send(data){
    let done;actions.push({data:{json:()=>data},waitUntil:p=>{done=p}});return done;
  }
  await send({kind:'alert',categories:['memory','disk','Secret'],body:'Secret'});
  assert.equal(receipts.length,0);assert.equal(notifications.length,1);
  assert.ok(!JSON.stringify(notifications).includes('Secret'));
  const ack='a'.repeat(32);
  await send({kind:'test',ack});
  assert.equal(receipts.length,1);
  assert.equal(receipts[0][0],'/api/resources/push-receipt');
  assert.equal(receipts[0][1].credentials,'omit');
  assert.deepEqual(JSON.parse(receipts[0][1].body),{ack});
  actions.notificationclick({notification:{close(){}},waitUntil(){}});
  assert.deepEqual(windows,['/resources/']);
  self.registration.showNotification=async()=>{throw Error('denied')};
  await assert.rejects(send({kind:'test',ack}));
  assert.equal(receipts.length,1);
});
