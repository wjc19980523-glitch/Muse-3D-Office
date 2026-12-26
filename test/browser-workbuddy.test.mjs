// 仅模拟 DOM、浏览器存储和网络，使用内存中的临时配对与真实加密模块。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { makeKeys, connect } from '../relay/public/secure.mjs';

const source = file => readFileSync(new URL('../relay/public/' + file, import.meta.url), 'utf8');
const ids = [...source('index.html').matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
const app = source('app.js').replace(/^import .* from '\.\/secure\.mjs';/m, '');
class Control {
  children = []; dataset = {}; textContent = ''; value = '';
  classList = {toggle(){}, remove(){}};
  toggleAttribute(name, value) { this[name] = value; }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, fn) { this['on' + name] = fn; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  contains() { return false; }
  focus() {}
}
async function setup() {
  const el = Object.fromEntries(ids.map(id => [id, new Control()]));
  const browser = await makeKeys(), worker = await makeKeys(), pairId = crypto.randomUUID();
  const channel = await connect(browser.privateKey, worker.publicKey, browser.publicKey, pairId);
  const remote = await connect(worker.privateKey, worker.publicKey, browser.publicKey, pairId, 'worker');
  const calls = [], saved = [];
  const meta = {pairId, phase:'paired', jobs:[], online:true, ready:true};
  const context = vm.createContext({
    window: Object.assign(new Control(), {scrollTo(){}}),
    document: {getElementById:id=>el[id], createElement:()=>new Control(), addEventListener(){}},
    crypto, channel, meta, calls, saved, setTimeout(){}, clearTimeout(){}
  });
  const run = code => vm.runInContext(code, context);
  run(app);
  run('state=meta;session=channel;store=async(n,op,k,v)=>saved.push(v);refresh=async(path,payload)=>calls.push({path,payload});render()');
  function select(target) {
    el.assignee.value = target;
    el.assignee.onchange();
  }
  async function send(text) {
    el.text.value = text;
    el.text.oninput();
    el.compose.onsubmit({preventDefault(){}});
    await run('current');
  }
  return {el, meta, remote, calls, saved, run, select, send};
}

test('浏览器 • 未授权、暂停、离线、错误标记及开发单不发送，不切回 Codex', async () => {
  const {el, meta, calls, saved, select, send} = await setup();
  assert.equal(el.assignee.value,'codex');
  await send('【WorkBuddy】汇总资料');
  assert.equal(el.send.disabled,true);
  select('workbuddy');
  for (const state of [undefined,'setup','paused','offline','unknown']) {
    meta.workbuddy = state;
    await send('汇总资料');
    assert.equal(el.send.disabled,true);
    assert.equal(el.assignee.value,'workbuddy');
    assert.equal(el.jobType.disabled,true);
    assert.equal(el.devTools.hidden,true);
  }
  meta.workbuddy = 'ready';
  await send('【项目 demo】\n修改代码');
  assert.equal(calls.length,0);
  assert.equal(saved.length,0);
});

test('浏览器 • Codex 仍为旧版三字段，WorkBuddy 的原单、重试和追问绑定员工', async () => {
  for (const target of ['codex','workbuddy']) {
    const {run, select, send, el, meta, saved, calls, remote} = await setup();
    const buddy = target === 'workbuddy';
    meta.ready = !buddy;
    meta.workbuddy = 'ready';
    select(target);
    await send('整理资料');
    const {id,box,createdAt} = saved[0];
    const route = buddy ? {target} : {};
    assert.deepEqual(await remote.open('request', id, box), {text:'整理资料',parent:'',at:createdAt,...route});
    assert.deepEqual({...calls[0].payload}, {pairId:meta.pairId,id,box,...route});
    await run('sendSaved(outbox)');
    assert.deepEqual(calls[0], calls[1]);
    meta.ready = true;
    await assert.rejects(run("sendSaved({...outbox,target:outbox.target?'codex':'workbuddy'})"),/员工/);
    assert.equal(calls.length,2);
    const result = await remote.seal('result', id, {text:'已汇总',files:[],proof:'ok'});
    meta.jobs = [{id,status:'done',ackAt:new Date().toISOString(),...route}];
    await run("outbox=undefined; select(meta.jobs[0].id); decrypt({...meta.jobs[0],box:saved[0].box,result:'bad'}).then(d=>{detail=d;render()})");
    assert.equal(el.follow.hidden,true);
    meta.result = result;
    await run("decrypt({...meta.jobs[0],box:saved[0].box,result:meta.result}).then(d=>{detail=d;render()})");
    assert.equal(el.answerText.textContent,'已汇总');
    assert.equal(el.jobAssignee.textContent,buddy?'WorkBuddy':'Codex');
    el.follow.onclick();
    assert.equal(el.assignee.disabled,true);
    assert.equal(el.assignee.value,target);
    meta.ready = true;
    select(buddy?'codex':'workbuddy');
    await send('跨员工追问');
    assert.equal(calls.length,2);
    select(target);
    await send('继续');
    const child = calls[2].payload;
    assert.equal((await remote.open('request', child.id, child.box)).parent,id);
    assert.equal(child.target,route.target);
  }
});

test('浏览器 • WorkBuddy 测试期仅可发一次固定文字，禁止追问', async () => {
  const {meta, saved, select, send, run, el, remote, calls} = await setup();
  meta.workbuddy = 'test';
  select('workbuddy');
  assert.equal(el.employeeState.textContent,'测试中');
  assert.equal(el.testHint.hidden,false);
  for(const invalid of ['真实文件','模拟文件验收 ',' 模拟文件验收','模拟文件验收\n'])await send(invalid);
  assert.equal(calls.length,0);
  await send('模拟文件验收');
  assert.equal(calls.length,1);
  const {id,box} = saved[0];
  assert.equal((await remote.open('request',id,box)).target,'workbuddy');
  meta.jobs = [{id,target:'workbuddy',status:'done'}];
  meta.result = await remote.seal('result',id,{text:'模拟',proof:'ok',files:[]});
  await run("outbox=undefined;select(meta.jobs[0].id);decrypt({...meta.jobs[0],box:saved[0].box,result:meta.result}).then(d=>{detail=d;render()})");
  assert.equal(el.follow.hidden,true);
  assert.equal(el.ack.hidden,false);
  el.new.onclick();
  await send('模拟文件验收');
  assert.equal(calls.length,1);
});

test('浏览器 • 已读、已完成、待收件各自按回执或状态统计，含无 target 原单', async () => {
  const {meta, run, el} = await setup();
  meta.jobs = [
    {id:'1',status:'done',target:'workbuddy',ackAt:'2025-01-01'},
    {id:'2',status:'done',target:'workbuddy'},
    {id:'3',status:'done'},
    {id:'4',status:'failed',ackAt:'2025-01-01'},
    {id:'5',status:'uncertain'},
    {id:'6',status:'queued'}
  ];
  run('render()');
  for(const [filter,name,count] of [['done','Done',3],['read','Read',2],['unread','Unread',3],['workbuddy','Buddy',2],['codex','Codex',4],['all','All',6]]){
    el.memberFilter.value = filter;
    el.memberFilter.onchange();
    assert.ok(el['count'+name].textContent.endsWith(' · '+count));
    assert.equal(el.history.children.length,count);
  }
  const first = el.history.children[0].children[0];
  assert.equal(first.children[0].textContent,'WorkBuddy');
  assert.equal(first.children[1].textContent,'已完成 · 已读');
});

test('浏览器 • 员工元数据或详情与任务密文不一致时禁止查看、确认和追问', async () => {
  const {meta, saved, send, run, el} = await setup();
  await send('只给 Codex 的资料');
  const {id,box} = saved[0];
  for(const [row,detail] of [['codex','workbuddy'],['workbuddy','codex'],['workbuddy','workbuddy']]) {
    meta.jobs = [{id,status:'running',target:row}];
    meta.read = {id,box,status:'running',target:detail};
    await run('select(meta.read.id); decrypt(meta.read).then(d=>{detail=d;render()})');
    assert.equal(el.requestText.textContent,'');
    assert.match(el.progress.textContent,/无法解密或核验/);
    assert.equal(el.follow.hidden,true);
    assert.equal(el.ack.hidden,true);
  }
});
