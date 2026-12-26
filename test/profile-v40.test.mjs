// Isolated UI checks. Real pickup crypto with ephemeral in-memory keys; no browser, storage or network.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import * as secure from '../relay/public/secure.mjs';

const read=name=>readFileSync(new URL('../relay/public/'+name,import.meta.url),'utf8');
const markup=read('index.html'),source=read('office.js').replace(/^export /gm,'').replaceAll("import('./secure.mjs')",'Promise.resolve(secure)');
const crew=['gpt','gemini','codex','workbuddy'],names=['GPT','Gemini','Codex','WorkBuddy'];
const id=crypto.randomUUID(),at=Date.now()-60000;
const steps=crew.map((employee,i)=>({employee,startedAt:at+i*9000,endedAt:at+i*9000+8000,
  file:'0'+(i+1)+names[i]+'.md',task:'模拟分工'+i,model:'模拟模型',modelSource:'回执'}));
const job={id,at,status:'done',target:'teamplus',createdAt:at,ackAt:at+56000,steps,members:crew,title:'非公开模拟单'};
const paired={phase:'paired',authorized:true,online:true,ready:true,workbuddy:'ready',gpt:'ready',gemini:'ready',jobs:[job],labels:{done:'已完成',running:'执行中',failed:'失败'}};
const update=stage=>({members:crew,stage,completed:crew.indexOf(stage)});
const step=()=>new Promise(resolve=>setImmediate(resolve));
class Node extends EventTarget{
  children=[];text='';dataset={};style={};value='';hidden=false;
  constructor(tag){super();this.tag=tag}
  *all(){for(const n of this.children){yield n;yield* n.all()}}
  get textContent(){return this.text+this.children.map(n=>n.textContent).join(' ')}
  set textContent(t){this.text=t;this.children=[]}
  append(...ns){for(const n of ns){this.children.push(n);n.parentElement=this}}
  remove(){if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(n=>n!==this)}
  replaceChildren(...ns){this.textContent='';this.append(...ns)}
  setAttribute(k,v){this[k]=v}
  querySelector(tag){return [...this.all()].find(n=>n.tag===tag)}
  showModal(){this.open=true}
  close(){this.open=false;this.onclose?.()}
  focus(){}
}
function view(api={},hash='#staff',fetch){
  const body=new Node('body');
  for(const [,tag,attrs] of markup.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/gi)){
    const node=new Node(tag);node.id=attrs.match(/\bid="([^"]+)"/)?.[1];
    if(!node.id&&!/data-(member|page|go)=/.test(attrs))continue;
    for(const [,k,v] of attrs.matchAll(/data-(page|member|go)="([^"]+)"/g))node.dataset[k]=v;
    node.hidden=/\shidden\b/.test(attrs);
    if(node.id?.startsWith('tag-')||node.id==='openComposer')node.append(new Node('span'));
    if(node.id==='openComposer')node.append(new Node('svg'));
    body.append(node)
  }
  const by=id=>[...body.all()].find(n=>n.id===id);
  const document=Object.assign(new EventTarget(),{body,createElement:t=>new Node(t),getElementById:by,
    querySelectorAll:q=>[...body.all()].filter(n=>Object.keys(n.dataset).some(k=>q.includes('[data-'+k+']'))),hidden:false});
  const location={hash},window=Object.assign(new EventTarget(),{document,location,scrollTo(){}});
  const timers=new Map();let sequence=0;
  const {mount,terminalEvent}=vm.runInNewContext(source+'\n;({mount,terminalEvent})',{
    document,window,location,secure,fetch,AbortSignal,history:{replaceState(){}},localStorage:{getItem(){}},
    setTimeout(fn,ms){timers.set(++sequence,{fn,ms});return sequence},clearTimeout:k=>timers.delete(k)
  });
  return {by,terminalEvent,window,document,timers,...mount(api)}
}
test('4.0 协作结束四个岗位均可查到原单，单击员工只解密一单，同步不触发额外读取',async()=>{
  const read=[],opened=[];
  const f=view({async profileJob(i){read.push(i);return job},open:i=>opened.push(i)});
  for(const role of ['muse','gpt','gemini','codex','buddy']){
    f.update(paired);
    const size=read.length;f.by('tag-'+role).onclick();
    await step();f.update(paired);assert.equal(read.length,size+1);
    assert.match(f.by('profileDesk').textContent,/非公开模拟单/);
    assert.match(f.by('profileDesk').textContent,/03Codex.md/);
    assert.match(f.by('profileDesk').textContent,/8.0 秒/);
    assert.match(f.by('profileLog').textContent,/1 单/);
    f.by('profileDesk').querySelector('button').onclick();
    assert.equal(opened.at(-1),id)
  }
});
test('4.0 在岗、等待和已交接相互独立，访客的返工气泡和交接进度仅使用脱敏岗位',()=>{
  const f=view(),liveJob={...job,status:'running',stage:'gemini'};
  f.update({...paired,jobs:[liveJob],progress:update('gemini')});
  assert.equal(f.by('state-gpt').textContent,'可接单');
  assert.equal(f.by('state-gemini').textContent,'执行中');
  assert.equal(f.by('state-codex').textContent,'排队中');
  const state={phase:'occupied',online:true,presence:{gpt:'running'},jobs:[liveJob],progress:{...update('gpt'),revisionRound:1,detail:'私有'}};
  f.update(state);f.by('tag-gpt').onclick();
  assert.match(f.by('profileBody').textContent,/Gemini 退回/);
  assert.match(f.by('tag-gpt').textContent,/修改中/);
  assert.doesNotMatch(f.by('profileBody').textContent,/非公开|私有|模拟|03Codex.md/);
  f.update({...state,online:false});
  assert.doesNotMatch(f.by('profileBody').textContent,/Gemini 退回/);
  const active={...paired,jobs:[liveJob]};
  assert.equal(f.terminalEvent(active,paired).delivered,'workbuddy');
  assert.equal(f.terminalEvent(active,{...paired,jobs:[{...job,status:'failed'}]}).issue,'gemini');
  assert.equal(f.terminalEvent(state,paired),undefined)
});
test('4.0 切换历史任务及撤销授权，迟到解密不得覆盖其他单或访客内容',async()=>{
  const cbs=[];
  const f=view({profileJob:()=>new Promise(r=>cbs.push(r))});
  const older={...job,id:crypto.randomUUID()};
  f.update({...paired,jobs:[job,older]});
  f.by('tag-buddy').onclick();
  const rows=[...f.by('profileLog').all()].filter(n=>n.tag==='button');
  rows[1].onclick();cbs[1]({...job,title:'历史模拟单'});await step();
  cbs[0](job);await step();
  assert.match(f.by('profileDesk').textContent,/历史模拟单/);
  assert.doesNotMatch(f.by('profileDesk').textContent,/非公开/);
  f.by('profileLog').querySelector('button').onclick();
  f.update({phase:'occupied',online:true,authorized:false,jobs:[job]});cbs[2](job);await step();
  assert.equal(f.by('profileBody').textContent,'')
});
const sampleKey='ABCDEFGHJKMNPQRSTVWXYZ2345';
async function owner(usage={},hash='#pickup',t=null){
  const access=await secure.pickupKeys(sampleKey,'encrypt'),pairId=crypto.randomUUID(),calls=[];
  let logs=[{...job,revision:{status:'approved',reason:'模拟需核实',first:steps.slice(0,2)}},
    {...job,status:'failed',target:'gpt',id:crypto.randomUUID(),title:'模拟异常',steps:[]},
    {...job,id:crypto.randomUUID(),title:'过期模拟',at:Date.now()-90000000}];
  let office={online:true,presence:{muse:'paired',gpt:'idle',gemini:'idle',codex:'idle',workbuddy:'idle'}};
  const state={},packet=await secure.sealDelivery({seal:async()=>''},access,pairId,id,'SJ-DEMO00000001','模拟终稿',[{name:'04WorkBuddy.md',content:'模拟终稿'}],{steps,checks:[]});
  const f=view({},hash,async(path,init)=>{
    assert.equal(path,'./api/pickup');assert.equal(init.credentials,'omit');
    const body=JSON.parse(init.body);assert.equal(body.token,access.token);assert.equal(body.office,true);
    calls.push(body.id);
    const limit={used:1,limit:2};
    const box=await secure.sealStats(access,pairId,{at:Date.now(),date:'今天',from:'2026-12-20',today:[],week:[],limits:{shared:limit,gemini:limit,workbuddy:limit},...usage});
    const rows=await Promise.all(logs.map(async j=>({id:j.id,sealed:await secure.sealStaffLog(access,pairId,j)})));
    const detail=body.id?{id,packet:packet.packet,ownerBox:packet.ownerBox}:undefined;
    return {status:state.reject?403:200,ok:!state.reject,json:async()=>({stats:{box,rows},pairId,office,jobs:[{id,completedAt:at+50000}],detail})}
  });
  const refresh=async()=>{const t=[...f.timers].find(([,v])=>v.ms===8000);assert.ok(t);f.timers.delete(t[0]);await t[1].fn()};
  if(t){
    const previous=Object.getOwnPropertyDescriptor(globalThis,'document');
    Object.defineProperty(globalThis,'document',{configurable:true,value:f.document});
    t.after(()=>{if(previous)Object.defineProperty(globalThis,'document',previous);else delete globalThis.document});
  }
  f.by('pickupInput').value=sampleKey;
  await f.by('pickupForm').onsubmit({preventDefault(){}});
  return {...f,refresh,state,calls,change:(j,s)=>{logs=j;office=s}}
}
test('4.1.3 本人取件链接先核对本人清单，再只加载本单。不存在的单不读取其他成果',async t=>{
  const wrong=await owner({},'#pickup/'+crypto.randomUUID());
  assert.deepEqual(wrong.calls,[undefined]);
  assert.match(wrong.by('pickupNote').textContent,/本单不在可取范围/);
  assert.doesNotMatch(wrong.by('pickupView').textContent,/模拟终稿/);
  const selected=await owner({},'#pickup/'+id,t);
  assert.deepEqual(selected.calls,[undefined,id]);
  assert.equal(selected.by('pickupView').hidden,false);
  assert.equal(selected.by('pickupFiles')['aria-pressed'],'true');
  assert.equal(selected.by('pickupWork')['aria-pressed'],'false');
  assert.match(selected.by('pickupView').textContent,/核对 Muse 发来的引文/);
  assert.match(selected.by('pickupView').textContent,/单独下载 04WorkBuddy.md/);
  assert.doesNotMatch(selected.by('pickupView').textContent,/转交方式|确认收到|复制已核对引文/);
});
test('本人会员用量展示累计次数，无上限时仅以已核实的套餐百分比生成进度条',async()=>{
  const {by}=await owner({
    limits:{shared:{used:28,limit:null},gemini:{used:6,limit:null},workbuddy:{used:10,limit:null}},
    quota:{shared:{at,windows:[{minutes:300,usedPercent:23.5}]},gemini:null,workbuddy:null}
  });
  by('pickupStats').onclick();
  const host=by('pickupUsage');
  assert.equal(host.hidden,false);
  assert.match(host.textContent,/本机不设每日次数上限/);
  assert.match(host.textContent,/GPT 与 Codex 共享 今日预留 28 次/);
  assert.match(host.textContent,/Gemini 今日预留 6 次/);
  assert.match(host.textContent,/WorkBuddy 今日预留 10 次/);
  assert.match(host.textContent,/5 小时窗口已用 23\.5%/);
  assert.doesNotMatch(host.textContent,/null|NaN|undefined/);
  const meters=[...host.all()].filter(n=>n.tag==='progress');
  assert.deepEqual(meters.map(m=>[m.max,m.value]),[[100,23.5]]);
});
test('4.0 本人工作日志按员工和状态筛选，保留选项、返工原因和取件功能，排除过期内容',async()=>{
  const {by,refresh,timers,calls}=await owner();
  assert.equal(by('pickupBoard').hidden,false);
  assert.match(by('pickupNow').textContent,/复审通过.*模拟需核实/);
  assert.match(by('pickupLog').textContent,/模拟异常/);assert.doesNotMatch(by('pickupLog').textContent,/过期模拟/);
  const role=by('pickupTeam').children.find(b=>b.textContent.includes('Codex'));role.onclick();
  assert.doesNotMatch(by('pickupLog').textContent,/模拟异常/);
  by('pickupFilter').value='rework';by('pickupFilter').onchange();
  assert.match(by('pickupNow').textContent,/原始需求、01GPT.md、02Gemini.md/);
  const lock=[...timers].find(([,v])=>v.ms===600000);
  await refresh();assert.equal(calls.length,2);assert.ok(timers.has(lock[0]));
  assert.match(by('pickupLogTitle').textContent,/Codex/);assert.equal(by('pickupFilter').value,'rework');
  by('pickupFiles').onclick();assert.equal(by('pickupList').hidden,false);
  assert.ok(![...timers.values()].some(v=>v.ms===8000));
  by('pickupStats').onclick();assert.equal(by('pickupUsage').hidden,false);
  lock[1].fn();assert.equal(by('pickupArea').hidden,true);
  for(const k of ['Team','Now','Usage','Log','List'])assert.equal(by('pickup'+k).textContent,'')
});
test('4.0 本人轮询检测角色推进，离线不推断工作，授权失效即锁定',async()=>{
  const {by,state,change,refresh}=await owner();
  const run={...job,status:'running',ackAt:undefined,steps:steps.slice(0,2)};
  change([run],{online:true,presence:{gpt:'idle',gemini:'running'},progress:update('gemini')});await refresh();
  assert.match(by('pickupNow').textContent,/2 \/ 4 步 · Gemini/);
  change([run],{online:false,progress:update('gemini')});await refresh();
  assert.match(by('pickupNow').textContent,/当前阶段尚未同步/);
  state.reject=true;await refresh();assert.equal(by('pickupArea').hidden,true);
  assert.doesNotMatch(by('pickupNow').textContent,/非公开/)
});
test('4.0 本人从工作看板按需解密，文件和自动报告共用一份回执，返回后保留筛选',async t=>{
  const {by,document,calls,timers}=await owner();
  const before=Object.getOwnPropertyDescriptor(globalThis,'document');
  Object.defineProperty(globalThis,'document',{configurable:true,value:document});
  t.after(()=>{if(before)Object.defineProperty(globalThis,'document',before);else delete globalThis.document});
  by('pickupTeam').children.find(n=>n.textContent.includes('Gemini')).onclick();
  await by('pickupNow').querySelector('button').onclick();
  assert.equal(calls.at(-1),id);
  assert.equal(by('pickupView').hidden,false);
  assert.match(by('pickupView').textContent,/执行验收报告-/);
  assert.match(by('pickupView').textContent,/04WorkBuddy.md/);
  assert.match(by('pickupView').textContent,/交接时间线/);
  assert.ok(![...timers.values()].some(v=>v.ms===8000));
  by('pickupView').querySelector('button').onclick();
  assert.match(by('pickupLogTitle').textContent,/Gemini/);
  assert.equal(by('pickupView').textContent,'');
  assert.equal(by('pickupBoard').hidden,false);
});
