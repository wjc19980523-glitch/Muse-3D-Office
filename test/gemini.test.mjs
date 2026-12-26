// 不产生真实目录、登录或模型请求。账户、用量、协议行、时间和账本全部在内存中构造。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import {randomUUID} from 'node:crypto';
import child from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

const original=new URL('../worker/process.mjs',import.meta.url).href;
const stub='data:text/javascript,'+encodeURIComponent(
  'export const home=".",conf=[],statusConf=[],model="fixture",version="test";'+
  'export const run=()=>{throw Error("禁止实际调用")},inspect=run,isolation=run;'
);
const hook=registerHooks({
  resolve(spec,context,next) {
    const resolved=next(spec,context);
    return resolved.url===original ? {url:stub,shortCircuit:true} : resolved;
  }
});
let geminiClient,gemModel,printArgs,quotaValid,parseTurn;
try {
  ({geminiClient,gemModel,printArgs,quotaValid,parseTurn}=await import('../worker/gemini.mjs'));
} finally { hook.deregister(); }

const start=Date.UTC(2030,0,1,4);
const mark='SJ-ABCDEF567890', answer='模拟复核结论，数字一致。';
const task={text:'核对示例资料',history:[],inputs:[{name:'草稿.md',content:'合成材料两条'}]};
const iso=ms=>new Date(ms).toISOString();
const account='alice@example.invalid', other='bob@example.invalid';
const signedIn=mail=>'Signed in as '+mail+' (Google OAuth).\r\n';
const report=()=>({
  status:'SUCCESS',command:{name:'usage',data:{groups:[{
    name:'Gemini Models',description:'Models in this group: Gemini Neon, Gemini Carbon, Gemini Helium, Gemini Hydrogen, Orchestrator (Neon), Orchestrator (Carbon)',
    buckets:['weekly','5h'].map(window=>({id:'gemini-'+window,window,remaining_fraction:0.7,
      reset_time:iso(start+3600000)}))
  }]}}
});
const group=data=>data.command.data.groups[0];
function events(proof=mark) {
  const conversation_id=randomUUID();
  return [
    {event:'init',conversation_id,init:{model:gemModel,permission_mode:'request-review'}},
    ...['user_input','thinking','agent_response','checkpoint'].map(step_type=>
      ({event:'step_update',step_update:{conversation_id,step_type}})),
    {event:'result',result:{status:'SUCCESS',conversation_id,response:proof+'\n'+answer+'\nEND-'+proof}}
  ];
}
const serialize=rows=>rows.map(r=>JSON.stringify(r)).join('\r\n')+'\r\n';

function fixture(t) {
  const spies=[],external=[];
  function prohibit(obj,name) {
    spies.push(t.mock.method(obj,name,()=>{external.push(name);throw Error('禁止外部调用');}));
  }
  t.after(()=>{
    for(const s of spies.reverse())s.mock.restore();
    syncBuiltinESMExports();
    assert.deepEqual(external,[],'不得读取真实账号、创建临时目录、执行 CLI 或访问网络');
  });
  for(const method of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])prohibit(child,method);
  prohibit(globalThis,'fetch');
  prohibit(os,'homedir');
  prohibit(fs,'createReadStream');
  prohibit(fs,'mkdtempSync');
  syncBuiltinESMExports();

  const pairId=randomUUID(), controller=new AbortController(), signal=controller.signal;
  const data=new Map([['grant',{pairId,until:start+86400000}]]);
  const f={pairId,controller,signal,time:start,used:0,login:signedIn(account),quota:report(),
    models:'gemini-4-neon-high\tGemini Neon (High)\r\ngemini-4-neon-xhigh\tGemini Neon (XHigh)\r\n',calls:[],inputs:[],checks:0,started:0,authorized:0,
    unexpected:[],deny:false,reply:proof=>serialize(events(proof))};
  const db={salt:Buffer.alloc(32,7),get:name=>structuredClone(data.get(name)??null),
    set:(name,value)=>data.set(name,structuredClone(value)),countGemini:()=>f.used};
  const check=async()=>{f.checks++;if(f.checkError)throw Error(f.checkError);};
  async function cli(args,token,input) {
    if(token!==signal)throw Error('错误的中断信号');
    token.throwIfAborted();
    const op=args.join(' ');
    f.calls.push(op);
    f.beforeCall?.(op);
    if(!input) {
      if(op==='login --status')return f.login;
      if(op==='usage --json')return JSON.stringify(f.quota);
      if(op==='models')return f.models;
    } else if(op===printArgs.join(' ')) {
      f.inputs.push(input);
      const request=JSON.parse(input);
      const proof=request.message.content.match(/SJ-[A-Z0-9]{12}/)?.[0];
      return f.reply(proof);
    }
    f.unexpected.push(op);
    throw Error('不允许的模拟命令');
  }
  t.after(()=>assert.deepEqual(f.unexpected,[]));
  const client=geminiClient(db,{check,cli,now:()=>f.time});
  const enroll=()=>client.enroll(pairId,signal);
  const status=(fresh=true)=>client.status(pairId,signal,fresh);
  const run=(overrides={})=>client.run({pairId,signal,task:structuredClone(task),
    authorize:async()=>{ f.authorized++;return !f.deny; },started:()=>{f.started++;},...overrides});
  return Object.assign(f,{db,client,enroll,status,run});
}

test('Gemini　周和五小时窗口均须至少剩余 10%，距重置严格超过四分钟',()=>{
  assert.ok(quotaValid(report(),start));
  for(const n of [0,1]) {
    const info=report(), b=group(info).buckets[n];
    b.remaining_fraction=0.1;
    b.reset_time=iso(start+240001);
    assert.ok(quotaValid(info,start));
    b.reset_time=iso(start+240000);
    assert.equal(quotaValid(info,start),false);
    b.reset_time='invalid';
    assert.equal(quotaValid(info,start),false);
    b.reset_time=iso(start+3600000);
    for(const value of [0.09999,0,-1,1.01,'0.7',NaN,Infinity,null,undefined]) {
      b.remaining_fraction=value;
      assert.equal(quotaValid(info,start),false);
    }
    b.remaining_fraction=1;
    assert.ok(quotaValid(info,start));
    b.id='other-'+b.window;
    assert.equal(quotaValid(info,start),false);
  }
});

test('Gemini　只记录真实回执提供的用量、窗口与思考档位，低余额可观察，换号不写入',async t=>{
  const f=fixture(t),observations=[];
  f.db.observeQuota=(pair,group,data)=>observations.push({pair,group,data});
  await f.enroll();
  assert.equal(observations.length,0);
  group(f.quota).buckets[0].remaining_fraction=0.04;
  assert.equal(await f.status(),'paused');
  assert.deepEqual(observations[0],{pair:f.pairId,group:'gemini',data:{at:start,windows:[
    {minutes:300,usedPercent:30,resetsAt:start+3600000},
    {minutes:10080,usedPercent:96,resetsAt:start+3600000}
  ]}});
  f.login=signedIn(other);
  assert.equal(await f.status(),'setup');
  assert.equal(observations.length,1);
  f.login=signedIn(account);
  f.quota=report();
  const initial=await f.run();
  assert.equal(initial.usage,null);
  assert.equal(initial.reportedEffort,null);
  assert.equal(initial.reportedWindow,null);
  f.reply=proof=>{
    const rows=events(proof);
    Object.assign(rows[0].init,{effort:'xhigh',context_window:123456});
    rows.at(-1).result.usage={input_tokens:35,output_tokens:14,account};
    return serialize(rows);
  };
  const next=await f.run();
  assert.deepEqual(next.usage,{input_tokens:35,output_tokens:14,total_tokens:null});
  assert.equal(next.reportedEffort,'xhigh');
  assert.equal(next.reportedWindow,123456);
  assert.ok(!JSON.stringify([observations,next]).includes(account));
});

test('Gemini　拒绝错误命令、模型分组错位、重复分组、重复窗口和缺失读数',()=>{
  for(const mutate of [
    i=>i.status='ERROR',i=>i.command.name='models',i=>group(i).name='Other Models',
    i=>group(i).description='Other',i=>i.command.data.groups.push(group(i)),
    i=>group(i).description='Gemini Hydrogen',i=>group(i).description='Gemini Neon Preview',
    i=>group(i).description='Orchestrator (Neon)',i=>group(i).description='Other Gemini Neon',
    i=>group(i).description=['Gemini Neon'],i=>group(i).buckets[0]=null,
    i=>group(i).buckets.pop(),i=>group(i).buckets.push(group(i).buckets[0]),
    i=>group(i).buckets[1]=group(i).buckets[0],i=>group(i).buckets[0].window='5h',
    i=>delete i.command.data
  ]) {
    const info=report();mutate(info);
    assert.equal(quotaValid(info,start),false);
  }
});

test('Gemini　未授权和无效配对不探测账号，授权只保存同一配对、账号摘要和模型',async t=>{
  const f=fixture(t);
  assert.equal(await f.status(),'setup');
  await assert.rejects(f.run());
  await assert.rejects(f.client.enroll(randomUUID(),f.signal));
  await assert.rejects(f.client.enroll('bad',f.signal));
  assert.equal(f.checks,0);
  assert.deepEqual(f.calls,[]);
  await f.enroll();
  const grant=f.db.get('geminiGrant');
  assert.deepEqual(Object.keys(grant).sort(),['model','pairId','tag']);
  assert.equal(grant.pairId,f.pairId);
  assert.equal(grant.model,gemModel);
  assert.match(grant.tag,/^[A-Za-z0-9_-]{43}$/);
  assert.ok(!JSON.stringify(grant).includes(account));
  assert.equal(await f.client.status(randomUUID(),f.signal,true),'setup');
  assert.equal(await f.status(false),'ready');
  assert.equal(f.checks,1);
  assert.equal(f.inputs.length,0);
  f.login=signedIn(account.toUpperCase());
  assert.equal(await f.status(),'ready');
  f.db.set('geminiGrant',{...grant,model:gemModel+'-other'});
  assert.equal(await f.status(),'setup');
  await assert.rejects(f.run());
  assert.equal(f.inputs.length,0);
});

test('Gemini　仅兼容原配对和原 OAuth 账号的旧型号授权，不改写数据库，不回落旧型号',async t=>{
  const f=fixture(t);
  await f.enroll();
  const old={...f.db.get('geminiGrant'),model:'gemini-4-hydrogen-low'};
  f.db.set('geminiGrant',old);
  f.db.set=()=>assert.fail('预检和执行不能重写旧的授权记录');
  assert.equal(gemModel,'gemini-4-neon-xhigh');
  assert.equal(await f.status(),'ready');
  assert.equal(f.inputs.length,0);
  f.login=signedIn(other);
  assert.equal(await f.status(),'setup');
  await assert.rejects(f.run(),/account/);
  assert.equal(f.inputs.length,0);
  f.login=signedIn(account);
  const valid=f.models;
  for(const bad of ['gemini-4-hydrogen-low\tGemini Hydrogen (Low)',
    'gemini-4-neon-high\tGemini Neon (High)',gemModel+'\tGemini Neon (High)',
    gemModel+'\tGemini Hydrogen (XHigh)',gemModel+'-other\tGemini Neon (XHigh)',valid+valid]) {
    f.models=bad;
    assert.equal(await f.status(),'offline');
    await assert.rejects(f.run(),/model/);
  }
  assert.equal(f.started,0);
  assert.equal(f.inputs.length,0);
  f.models=valid;
  assert.equal((await f.run()).ok,true);
  assert.equal(f.inputs.length,1);
  assert.deepEqual(f.db.get('geminiGrant'),old);
  assert.ok(!f.calls.some(op=>op.includes('hydrogen')));
});

test('Gemini　相近型号、不同配对、缺少账号标签及替换标签均不能复用已通过的预检',async t=>{
  const f=fixture(t);
  await f.enroll();
  const old={...f.db.get('geminiGrant'),model:'gemini-4-hydrogen-low'};
  f.calls.length=0;
  for(const changed of [{model:'gemini-4-hydrogen-high'},{model:old.model+' '},{model:'gemini-4-neon-high'},
    {model:'Gemini-4-Hydrogen-low'},{pairId:randomUUID()},{tag:''},{tag:null},{tag:undefined}]) {
    f.db.set('geminiGrant',{...old,...changed});
    assert.equal(await f.status(false),'setup');
    await assert.rejects(f.run(),/grant/);
  }
  assert.equal(f.calls.length,0);
  f.db.set('geminiGrant',{...old,tag:'Z'.repeat(43)});
  assert.notEqual(await f.status(false),'ready');
  assert.equal(await f.status(),'setup');
  await assert.rejects(f.run(),/account/);
  assert.equal(f.started,0);
  assert.equal(f.inputs.length,0);
});

test('Gemini　运行环境校验、OAuth 身份、用量和可用模型有一项不符合就不登记',async t=>{
  const f=fixture(t);
  for(const failure of ['binary','version','config']) {
    f.checkError=failure;
    await assert.rejects(f.enroll());
  }
  assert.deepEqual(f.calls,[]);
  f.checkError=null;
  for(const login of ['Signed out.',signedIn(account).replace('Google OAuth','API Key'),signedIn(account)+signedIn(other)]) {
    f.login=login;
    await assert.rejects(f.enroll());
  }
  f.login=signedIn(account);
  group(f.quota).buckets[0].remaining_fraction=0;
  await assert.rejects(f.enroll());
  f.quota=report();
  f.models=gemModel+'-other\tGemini Neon (XHigh)\n';
  await assert.rejects(f.enroll());
  assert.equal(f.db.get('geminiGrant'),null);
  assert.equal(f.inputs.length,0);
});

test('Gemini　并发刷新合并探测，历史次数不影响接单，低余额暂停，离线及换号不沿用已缓存身份',async t=>{
  const f=fixture(t);
  await f.enroll();
  f.calls.length=0;
  assert.deepEqual(await Promise.all(Array.from({length:6},()=>f.status())),Array(6).fill('ready'));
  assert.equal(f.calls.filter(x=>x==='usage --json').length,1);
  f.used=100;
  assert.equal(await f.status(),'ready');
  group(f.quota).buckets[1].remaining_fraction=0.03;
  assert.equal(await f.status(),'paused');
  await assert.rejects(f.run());
  f.quota=report();
  f.checkError='binary';
  assert.equal(await f.status(),'offline');
  f.checkError=null;
  f.login=signedIn(other);
  const original=f.db.get('geminiGrant');
  assert.equal(await f.status(),'setup');
  await assert.rejects(f.enroll());
  await assert.rejects(f.run());
  assert.deepEqual(f.db.get('geminiGrant'),original);
  assert.equal(f.inputs.length,0);
  assert.equal(f.started,0);
});

test('Gemini　只经标准输入发送一次，禁用购买、工具和服务器，答复通过双重标记',async t=>{
  const f=fixture(t);
  await f.enroll();
  const result=await f.run();
  assert.equal(result.ok,true);
  assert.equal(result.code,0);
  assert.equal(result.completed,true);
  assert.equal(result.actualModel,'gemini-4-neon-xhigh');
  assert.equal(result.effort,'xhigh');
  assert.equal(f.started,1);
  assert.equal(f.inputs.length,1);
  assert.equal(f.authorized,2);
  const body=JSON.parse(f.inputs[0]);
  assert.equal(body.event,'user');
  assert.match(body.message.content,/Gemini/);
  assert.ok(body.message.content.includes(task.inputs[0].content));
  assert.ok(!body.message.content.includes(account));
  const proof=body.message.content.match(/SJ-[0-9A-F]{12}/)[0];
  assert.deepEqual(result.answer,{proof,text:answer,files:[]});
  for(const secret of [account,task.text,task.inputs[0].content,proof])assert.ok(!f.calls.join('\n').includes(secret));
  const arg=flag=>printArgs[printArgs.indexOf(flag)+1];
  assert.ok(printArgs.includes('--no-server')&&printArgs.includes('--disable-slash-commands'));
  assert.equal(arg('--model'),gemModel);
  assert.equal(arg('--model'),'gemini-4-neon-xhigh');
  assert.equal(printArgs.filter(arg=>arg==='--model').length,1);
  assert.equal(printArgs.filter(arg=>arg==='--settings').length,1);
  assert.equal(arg('--mode'),'plan');
  assert.equal(arg('--input-format'),'stream-json');
  assert.equal(arg('--output-format'),'stream-json');
  const settings=JSON.parse(arg('--settings'));
  assert.equal(settings.useG1Credits,false);
  assert.equal(settings.allowNonWorkspaceAccess,false);
  assert.deepEqual(settings.permissions.allow,[]);
  for(const op of ['read_file','write_file','read_url','execute_url','command','mcp'])
    assert.ok(settings.permissions.deny.includes(op+'(*)'));
});

test('Gemini　预检后临时换号、执行授权拒绝和取消都不会开始推理',async t=>{
  const f=fixture(t);
  await f.enroll();
  f.beforeCall=op=>{if(op==='models')f.login=signedIn(other);};
  await assert.rejects(f.run());
  f.beforeCall=null;
  f.login=signedIn(account);
  f.deny=true;
  await assert.rejects(f.run());
  f.deny=false;
  f.controller.abort();
  await assert.rejects(f.run());
  assert.equal(f.started,0);
  assert.equal(f.inputs.length,0);
});

test('Gemini　登记途中换号、配对到期或换配对均不得保存授权',async t=>{
  const f=fixture(t);
  for(const revoke of [
    ()=>{f.login=signedIn(other);},
    ()=>{f.db.set('grant',{pairId:randomUUID(),until:f.time+600000});},
    ()=>{f.time+=600000;}
  ]) {
    f.time=start;
    f.login=signedIn(account);
    f.db.set('grant',{pairId:f.pairId,until:f.time+600000});
    f.beforeCall=op=>{if(op==='models')revoke();};
    await assert.rejects(f.enroll());
    assert.equal(f.db.get('geminiGrant'),null);
  }
  assert.equal(f.inputs.length,0);
});

for(const phase of [1,2]) {
  test('Gemini　'+(phase===1?'发送前':'交付前')+'复查授权，检测到本机解绑或过期即停止',async t=>{
    const f=fixture(t);
    await f.enroll();
    const original=f.db.get('geminiGrant');
    for(const revoke of [
      ()=>f.db.set('geminiGrant',null),
      ()=>f.db.set('grant',null),
      ()=>f.db.set('grant',{pairId:f.pairId,until:f.time})
    ]) {
      f.db.set('grant',{pairId:f.pairId,until:f.time+600000});
      f.db.set('geminiGrant',original);
      let checks=0;
      const before=f.inputs.length;
      await assert.rejects(f.run({authorize:async()=>{
        if(++checks===phase)revoke();
        return true;
      }}));
      assert.equal(checks,phase);
      assert.equal(f.inputs.length-before,phase-1);
      assert.equal(await f.status(false),'setup');
      await assert.rejects(f.run());
      assert.equal(f.inputs.length-before,phase-1);
    }
  });
}

for(const reason of ['换号','授权撤销','中断','超时','回执错位']) {
  test('Gemini　执行后'+reason+'不交付且不重复请求',async t=>{
    const f=fixture(t);
    await f.enroll();
    f.reply=proof=>{
      if(reason==='换号')f.login=signedIn(other);
      if(reason==='授权撤销')f.deny=true;
      if(reason==='中断')f.controller.abort();
      if(reason==='超时')throw Error('模拟超时');
      return serialize(events(reason==='回执错位'?mark:proof));
    };
    await assert.rejects(f.run());
    assert.equal(f.started,1);
    assert.equal(f.inputs.length,1);
  });
}

test('Gemini　拒绝工具、未知事件、跨会话、错误模型或模式、失败与畸形结果',()=>{
  assert.deepEqual(parseTurn(serialize(events()),mark),{proof:mark,text:answer,files:[]});
  const explicit=events();
  explicit[0].init.effort='xhigh';
  assert.deepEqual(parseTurn(serialize(explicit),mark),{proof:mark,text:answer,files:[]});
  for(const mutate of [
    rows=>rows[0].init.model+='-other',rows=>rows[0].init.permission_mode='allow',
    rows=>rows[0].init.model='gemini-4-hydrogen-low',rows=>rows[0].init.model='gemini-4-neon-high',
    rows=>rows[0].init.effort='high',
    rows=>rows[1].step_update.tool_name='read_file',rows=>rows[1].step_update.tool_info={},
    rows=>rows[1].step_update.step_type='tool_call',rows=>rows[1].event='unknown',
    rows=>rows[0].conversation_id=randomUUID(),rows=>rows[1].step_update.conversation_id=randomUUID(),
    rows=>rows.at(-1).result.status='ERROR',rows=>rows.at(-1).result.error='模拟拒绝',
    rows=>rows.shift(),rows=>rows.pop(),rows=>rows.push(rows.at(-1)),rows=>rows.unshift(rows[0])
  ]) {
    const rows=events();mutate(rows);
    assert.throws(()=>parseTurn(serialize(rows),mark));
  }
  assert.throws(()=>parseTurn('not json',mark));
});

test('Gemini　拒绝正文外额外内容、混用标记、重复标记、空白或过长正文',()=>{
  for(const text of [answer,mark+'\n'+answer,mark+'\n'+answer+'\nEND-SJ-000000000000',
    mark+'\n'+mark+'\nEND-'+mark,mark+'\n \nEND-'+mark,'前缀\n'+mark+'\n'+answer+'\nEND-'+mark,
    mark+'\n'+answer+'\nEND-'+mark+'\n后缀',mark+'\n'+'x'.repeat(25001)+'\nEND-'+mark]) {
    const rows=events();
    rows.at(-1).result.response=text;
    assert.throws(()=>parseTurn(serialize(rows),mark));
  }
});
