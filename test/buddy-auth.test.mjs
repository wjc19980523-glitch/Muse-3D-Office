import {writeFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {bindPersonal,manageBuddy,consentListener,configState,credentials,unlinkBuddy,verifiedDelivery} from '../worker/buddy-auth.mjs';

const scope='user.localassistant.readable user.localassistant.invokable';
const https='https://office.example.test/workbuddy/callback';
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'buddy-test-')), pair=randomUUID();
  writeFileSync(join(root,'target.json'),JSON.stringify({url:'https://office.example.test/',secret:'A'.repeat(43)}));
  const db=new DatabaseSync(join(root,'dispatch.sqlite'));
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
  db.exec('CREATE TABLE settings(name TEXT PRIMARY KEY,value TEXT)');
  db.exec('CREATE TABLE jobs(pair TEXT NOT NULL,payload TEXT NOT NULL)');
  const trial=(data,bindPair=pair)=>db.prepare('INSERT INTO jobs VALUES (?,?)').run(bindPair,JSON.stringify(data));
  function grant(pairId) {
    db.prepare("INSERT OR REPLACE INTO settings VALUES ('grant',?)").run(JSON.stringify({pairId,until:Date.now()+86400000}));
  }
  grant(pair);
  const logs=[], result={token_type:'Bearer',access_token:'fake_access_123',refresh_token:'fake_refresh_1',
    expires_in:3600,open_id:'synthetic_open_id',scope};
  const forms=[];
  t.mock.method(globalThis,'fetch',async(url,opt)=>{
    assert.equal(url,'https://www.workbuddy.cn/openapi/v2/token');
    assert.equal(opt.redirect,'error');
    forms.push(Object.fromEntries(opt.body));
    return Response.json(result);
  });
  const run=(...answers)=>manageBuddy(root,async()=>answers.shift(),s=>logs.push(s),async(id,uri)=>{
    assert.equal(id,'synthetic_client');
    assert.equal(uri,https);
    return 'synthetic_code';
  });
  const bind=()=>run('1','POINTS','TEST','','synthetic_client','fake_client_secret');
  return {root,pair,grant,logs,result,forms,run,bind,trial};
}
test('回环授权仅转到官方页面，校验两项权限、浏览器与 state',async t=>{
  const root=mkdtempSync(join(tmpdir(),'callback-test-'));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  writeFileSync(join(root,'target.json'),JSON.stringify({url:'https://office.example.test/',secret:'A'.repeat(43)}));
  const code=await consentListener('synthetic_client',https,async url=>{
    const request=(path='',cookie='')=>fetch(url+path,{redirect:'manual',headers:{cookie}});
    const first=await request();
    const dest=new URL(first.headers.get('location'));
    assert.equal(dest.origin+dest.pathname,'https://www.workbuddy.cn/openapi/v2/authorize');
    assert.equal(dest.searchParams.get('scope'),scope);
    assert.equal(dest.searchParams.get('redirect_uri'),https);
    const state=dest.searchParams.get('state'),cookie=first.headers.get('set-cookie').split(';')[0];
    assert.match(state,/^[\w-]{43}$/);
    const path='callback?code=demo&state='+state;
    assert.equal((await request(path)).status,403);
    assert.equal((await request(path+'&state=x',cookie)).status,403);
    assert.equal((await request(path,cookie)).status,200);
  },0,root);
  assert.equal(code,'demo');
});
test('未确认积分或测试不得授权，超出权限绝不落盘',async t=>{
  const a=fixture(t);
  await a.run('1','NO'); await a.run('1','POINTS','NO');
  assert.equal(a.forms.length,0);
  a.result.scope+=' user.profile.readable';
  await assert.rejects(a.bind());
  assert.equal(configState(a.root,a.pair),'setup');
  assert.equal(await credentials(a.root,a.pair),null);
});
test('临时合成授权经当前用户 DPAPI 保存，绑定配对且须再次确认才能启用', {skip:process.platform!=='win32'},async t=>{
  const a=fixture(t);
  await a.bind();
  const first=await credentials(a.root,a.pair);
  assert.equal(first?.mode,'test');
  assert.equal(first.token,a.result.access_token);
  assert.match(first.accountKey,/^[a-f0-9]{64}$/);
  assert.equal(configState(a.root,a.pair),'configured');
  assert.equal(configState(a.root,randomUUID()),'setup');
  for(const text of ['fake_client_secret',a.result.access_token,a.result.refresh_token,a.result.open_id]){
    assert.ok(!readFileSync(join(a.root,'workbuddy.dpapi.sqlite')).includes(text));
    assert.ok(!a.logs.join('').includes(text));
  }
  await a.run('2','POINTS','ENABLE5');
  assert.equal((await credentials(a.root,a.pair)).mode,'test');
  assert.match(a.logs.at(-1),/尚未找到/);
  a.trial(sample(first.accountKey));
  await a.run('2','POINTS','ENABLE5');
  const enabled=await credentials(a.root,a.pair);
  assert.equal(enabled.mode,'enabled');
  assert.equal(enabled.accountKey,first.accountKey);
  a.grant(randomUUID());
  assert.equal(await credentials(a.root,a.pair),null);
  await a.run('3');
  assert.equal(configState(a.root,a.pair),'setup');
});
const sample=buddyAccount=>({target:'workbuddy',buddyTest:true,buddyReserved:true,buddyAccount,status:'done',received:Date.now(),paths:['demo.md']});
test('正式启用须同配对同账号且模拟任务成功送达，拒绝混单和未完成结果',t=>{
  const a=fixture(t),account='c'.repeat(64),good=sample(account);
  a.trial(good,randomUUID());
  for(const changes of [{target:'codex'},{buddyTest:false},{buddyReserved:false},{buddyAccount:'d'.repeat(64)},
    {status:'failed'},{status:'uncertain'},{received:0},{paths:[]}]){
    a.trial({...good,...changes});
    assert.equal(verifiedDelivery(a.root,a.pair,account),false);
  }
  a.trial(good);
  assert.equal(verifiedDelivery(a.root,a.pair,account),true);
});
test('个人版配对仅存授权摘要，未登录或换账号不能注册，未通过验收不得转正式', {skip:process.platform!=='win32'},async t=>{
  const a=fixture(t);
  await assert.rejects(bindPersonal(a.root,async()=>null));
  assert.equal(configState(a.root,a.pair),'setup');
  const key='b'.repeat(64);
  assert.equal(await bindPersonal(a.root,async()=>key),'test');
  assert.equal(configState(a.root,a.pair),'cli');
  assert.ok(!readFileSync(join(a.root,'workbuddy.dpapi.sqlite')).includes(key));
  assert.equal(await bindPersonal(a.root,async()=>key),'test');
  await assert.rejects(bindPersonal(a.root,async()=>'d'.repeat(64)));
  await a.run('2','POINTS','ENABLE5');
  assert.match(a.logs.at(-1),/尚未找到/);
  const other=randomUUID();
  a.grant(other);
  assert.equal(configState(a.root,other),'setup');
  assert.equal(await credentials(a.root,a.pair),null);
  unlinkBuddy(a.root);
  assert.equal(configState(a.root,a.pair),'setup');
  assert.equal(a.forms.length,0);
});
test('刷新校验账号，撤销和中止后不得继续返回旧令牌', {skip:process.platform!=='win32'}, async t=>{
  const a=fixture(t);
  a.result.expires_in=61;
  await a.bind();
  const now=Date.now()+3000;
  t.mock.method(Date,'now',()=>now);
  a.result.open_id='other';
  assert.equal(await credentials(a.root,a.pair),null);
  assert.equal(a.forms.at(-1).grant_type,'refresh_token');
  a.result.open_id='synthetic_open_id';
  a.result.access_token='new_synthetic_token';
  delete a.result.refresh_token;
  assert.equal((await credentials(a.root,a.pair))?.token,a.result.access_token);
  assert.equal(await credentials(a.root,a.pair,AbortSignal.abort()),null);
  Date.now.mock.mockImplementation(()=>now+3000);
  let refreshed=false;
  globalThis.fetch.mock.mockImplementation(async()=>{
    refreshed=true;
    unlinkBuddy(a.root);
    return Response.json(a.result);
  });
  assert.equal(await credentials(a.root,a.pair),null);
  assert.equal(refreshed,true);
  assert.equal(configState(a.root,a.pair),'setup');
  assert.equal(await credentials(a.root,a.pair),null);
});
